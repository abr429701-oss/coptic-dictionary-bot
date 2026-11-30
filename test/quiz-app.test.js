// Oral quiz inside the web app (2026-11-30): the app offers the same
// quiz as the bots, same rules, same shared state by CODE —
//   GET /quiz-app?code=&lesson=
//   POST /quiz-app-answer { code, lessonId, wordIndex, chosen }
//   POST /quiz-app-record { code, lessonId, wordIndex, chosen, duration, size }
// Code-authenticated, NOT Bearer (the app must never hold the registry
// secret). A code is valid only when lookupCodeName finds it in the
// live registration sheet — a forged code gets 400 and never sees the
// audio. correctSlot never leaves the Worker. The one-attempt gate
// applies with NO admin exemption in the app. The recording is
// validated by metadata only — the app sends duration + size, never
// the audio bytes.
import test from "node:test";
import assert from "node:assert/strict";
import worker, { UserStore, resetCodeSheetCache } from "../src/index.js";
import {
  ORAL_QUIZ_LESSON_ID,
  quizDataKey,
  quizAudioKey,
  getSharedQuizState,
} from "../src/oral-quiz.js";

const token = "test-token";
const secret = "test-secret-should-be-long-enough";
const SHAFAWY_URL = "https://script.google.com/macros/s/APPTEST/exec";
const env = {
  TELEGRAM_BOT_TOKEN: token,
  WEBHOOK_SECRET: secret,
  GETCODE_REGISTRY_SECRET: "quiz-shared-secret",
  SHAFAWY_SHEET_URL: SHAFAWY_URL,
  SHAFAWY_SHEET_SECRET: "test-shafawy-secret",
};
const BASE = "https://coptic-dictionary-bot.abr429701.workers.dev";
// Code in the stubbed registration sheet (same fixture as the
// /checkcode tests in worker.test.js).
const CODE = "54917515";
const NAME = "هيلانة ادورد حنا";
const LESSON = ORAL_QUIZ_LESSON_ID;
const WORDS = ["Ⲁⲧ", "Ⲧⲁ", "Ⲥⲁⲛ", "Ⲛⲁ"];
const SLOTS = [1, 0, 2, 1];

const CODE_SHEET_CSV = [
  '"الرقم الكودي","الاسم ثلاثي","رقم الموبايل"',
  `"${CODE}","${NAME}","1202208368"`,
  '"3442935","هيلانة ادورد حنا","1202208368"',
  '"1","2"',
].join("\n");

function fakeKv() {
  const store = new Map();
  store.set("pro:weekly:last", Date.now()); // suppress the weekly-summary tick
  const storage = {
    get: async (key) => store.get(key),
    put: async (key, value) => { store.set(key, value); },
    delete: async (key) => { store.delete(key); },
    list: async ({ prefix = "", startAfter, limit } = {}) => {
      let entries = [...store].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      if (startAfter) entries = entries.filter(([key]) => key > startAfter);
      return new Map(limit ? entries.slice(0, limit) : entries);
    },
    setAlarm: async () => {},
  };
  const object = new UserStore({ storage }, env);
  return {
    store,
    object,
    idFromName: (name) => name,
    get: () => ({ fetch: (url, options) => object.fetch(new Request(url, options)) }),
  };
}

function seedQuizRecord(kv, lessonId = LESSON) {
  const recordWords = WORDS.map((word, i) => {
    const wordId = `w${i}`;
    kv.store.set(quizAudioKey(lessonId, wordId), Buffer.from(`fake-ogg-bytes-${i}`).toString("base64"));
    return { word, wordId, audio: quizAudioKey(lessonId, wordId), correctSlot: SLOTS[i] };
  });
  kv.store.set(quizDataKey(lessonId), { lessonId, lessonTitle: "الدرس الاول", words: recordWords });
  return recordWords;
}

// Global fetch serves the registration sheet (lookupCodeName) and the
// Shafawy Apps Script (postShafawyGrade); every Shafawy grade is
// recorded so the tests can prove the per-word post happened.
function mockFetch(shafawyCalls) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const urlStr = String(url);
    if (urlStr.includes("docs.google.com")) {
      return new Response(CODE_SHEET_CSV, { status: 200, headers: { "content-type": "text/csv" } });
    }
    if (urlStr === SHAFAWY_URL) {
      let grade = null;
      try { grade = JSON.parse(options.body ?? "null"); } catch { grade = null; }
      shafawyCalls.push(grade);
      return Response.json({ ok: true, row: 2 + shafawyCalls.length, updated: false });
    }
    return Response.json({ ok: true, result: { message_id: 900 } });
  };
  return realFetch;
}

async function call(kvEnv, method, path, body = undefined) {
  const init = { method, headers: { "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await worker.fetch(new Request(`${BASE}${path}`, init), kvEnv, {});
  return { status: res.status, body: await res.json() };
}

const recordBody = (wordIndex, chosen, duration = 5, size = 5000) => ({
  code: CODE, lessonId: LESSON, wordIndex, chosen, duration, size,
});

test("GET /quiz-app: forged code gets 400 and never sees the audio", async () => {
  resetCodeSheetCache();
  const kv = fakeKv();
  seedQuizRecord(kv);
  const kvEnv = { ...env, USERS: kv };
  const shafawyCalls = [];
  const realFetch = mockFetch(shafawyCalls);
  try {
    const forged = await call(kvEnv, "GET", `/quiz-app?code=99999999&lesson=${LESSON}`);
    assert.equal(forged.status, 400);
    assert.equal(forged.body.error, "bad-code");
    assert.ok(!JSON.stringify(forged.body).includes("ZmFrZS1vZ2ctYnl0ZXM"), "no audio bytes in a forged-code reply");
    const malformed = await call(kvEnv, "GET", `/quiz-app?code=abc&lesson=${LESSON}`);
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.error, "bad-code");
    const missing = await call(kvEnv, "GET", `/quiz-app?code=${CODE}&lesson=m_learn_l1_04`);
    assert.equal(missing.body.ok, false);
    assert.equal(missing.body.error, "no-lesson");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("GET /quiz-app: valid code gets the lesson with audio but no correctSlot", async () => {
  resetCodeSheetCache();
  const kv = fakeKv();
  seedQuizRecord(kv);
  const kvEnv = { ...env, USERS: kv };
  const shafawyCalls = [];
  const realFetch = mockFetch(shafawyCalls);
  try {
    const res = await call(kvEnv, "GET", `/quiz-app?code=${CODE}&lesson=${LESSON}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.name, NAME);
    assert.equal(res.body.lesson.lessonId, LESSON);
    assert.equal(res.body.lesson.words.length, 4);
    for (const w of res.body.lesson.words) {
      assert.ok(typeof w.audio === "string" && w.audio.length > 0, "each word carries its voice");
      assert.equal(w.correctSlot, undefined, "correctSlot never leaves the Worker");
    }
    assert.equal(res.body.progress, null, "fresh quiz has no progress yet");
    assert.equal(res.body.completed, null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("POST /quiz-app-answer: verdict + feedback, no state change, forged code fails", async () => {
  resetCodeSheetCache();
  const kv = fakeKv();
  seedQuizRecord(kv);
  const kvEnv = { ...env, USERS: kv };
  const shafawyCalls = [];
  const realFetch = mockFetch(shafawyCalls);
  try {
    // Word 0 correctSlot is 1: choosing 1 is right, 0 is wrong.
    const right = await call(kvEnv, "POST", "/quiz-app-answer", { code: CODE, lessonId: LESSON, wordIndex: 0, chosen: 1 });
    assert.equal(right.body.ok, true);
    assert.equal(right.body.correct, true);
    assert.equal(right.body.correctSlot, 1);
    assert.match(right.body.feedback, /✅ صح/);
    const wrong = await call(kvEnv, "POST", "/quiz-app-answer", { code: CODE, lessonId: LESSON, wordIndex: 0, chosen: 0 });
    assert.equal(wrong.body.correct, false);
    assert.match(wrong.body.feedback, /❌ غلط/);
    assert.match(wrong.body.feedback, /النطق الصح هو رقم 2/);
    const forged = await call(kvEnv, "POST", "/quiz-app-answer", { code: "99999999", lessonId: LESSON, wordIndex: 0, chosen: 1 });
    assert.equal(forged.status, 400);
    assert.equal(forged.body.error, "bad-code");
    const badSlot = await call(kvEnv, "POST", "/quiz-app-answer", { code: CODE, lessonId: LESSON, wordIndex: 0, chosen: 5 });
    assert.equal(badSlot.status, 400);
    // Answering changes nothing on its own — no progress, no grade.
    const state = await getSharedQuizState((p) => kv.object.fetch(new Request("https://do.local/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) })).then((r) => r.json()), CODE, LESSON);
    assert.equal(state.progress, null);
    assert.equal(shafawyCalls.length, 0, "no Shafawy post for an answer alone");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("POST /quiz-app-record: invalid recording rejected, nothing saved", async () => {
  resetCodeSheetCache();
  const kv = fakeKv();
  seedQuizRecord(kv);
  const kvEnv = { ...env, USERS: kv };
  const shafawyCalls = [];
  const realFetch = mockFetch(shafawyCalls);
  try {
    const short = await call(kvEnv, "POST", "/quiz-app-record", recordBody(0, 1, 0.5, 5000));
    assert.equal(short.body.ok, false);
    assert.equal(short.body.error, "invalid-recording");
    assert.equal(short.body.reason, "short");
    assert.match(short.body.text, /قصير جدًا/);
    const long = await call(kvEnv, "POST", "/quiz-app-record", recordBody(0, 1, 70, 5000));
    assert.equal(long.body.reason, "long");
    const tiny = await call(kvEnv, "POST", "/quiz-app-record", recordBody(0, 1, 5, 100));
    assert.equal(tiny.body.reason, "tiny");
    const fresh = await call(kvEnv, "GET", `/quiz-app?code=${CODE}&lesson=${LESSON}`);
    assert.equal(fresh.body.progress, null, "rejected recordings save nothing");
    assert.equal(shafawyCalls.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("POST /quiz-app-record: full 4-word flow, per-word Shafawy grades, then already-done", async () => {
  resetCodeSheetCache();
  const kv = fakeKv();
  seedQuizRecord(kv);
  const kvEnv = { ...env, USERS: kv };
  const shafawyCalls = [];
  const realFetch = mockFetch(shafawyCalls);
  try {
    // Word 0: correct (slot 1) → 2/8, next word 1.
    const w0 = await call(kvEnv, "POST", "/quiz-app-record", recordBody(0, 1));
    assert.equal(w0.body.ok, true);
    assert.equal(w0.body.score, 2);
    assert.equal(w0.body.total, 8);
    assert.equal(w0.body.nextWordIndex, 1);
    assert.equal(w0.body.finished, false);
    assert.equal(shafawyCalls.length, 1, "one Shafawy post per solved word");
    assert.equal(shafawyCalls[0].code, CODE);
    assert.equal(shafawyCalls[0].lesson, "الدرس الاول");
    assert.equal(shafawyCalls[0].score, 2);
    assert.equal(shafawyCalls[0].total, 8);
    assert.equal(shafawyCalls[0].platform, "التطبيق");
    assert.equal(shafawyCalls[0].name, NAME);
    // Progress round-trip: the next GET resumes at word 1.
    const resumed = await call(kvEnv, "GET", `/quiz-app?code=${CODE}&lesson=${LESSON}`);
    assert.equal(resumed.body.progress.wordIndex, 1);
    assert.equal(resumed.body.progress.score, 2);
    // Duplicate submit of the solved word returns the current state
    // without a second grade post.
    const dup = await call(kvEnv, "POST", "/quiz-app-record", recordBody(0, 1));
    assert.equal(dup.body.ok, true);
    assert.equal(dup.body.alreadySolved, true);
    assert.equal(dup.body.nextWordIndex, 1);
    assert.equal(shafawyCalls.length, 1, "no duplicate Shafawy post");
    // Out-of-order submit is a bad request.
    const skipped = await call(kvEnv, "POST", "/quiz-app-record", recordBody(2, 2));
    assert.equal(skipped.status, 400);
    // Word 1: wrong pick (slot 0, chose 1) → poll 0 + record 1 → 3/8.
    const w1 = await call(kvEnv, "POST", "/quiz-app-record", recordBody(1, 1));
    assert.equal(w1.body.score, 3);
    assert.equal(w1.body.nextWordIndex, 2);
    // Word 2: correct (slot 2) → 5/8.
    const w2 = await call(kvEnv, "POST", "/quiz-app-record", recordBody(2, 2));
    assert.equal(w2.body.score, 5);
    assert.equal(w2.body.nextWordIndex, 3);
    // Word 3: correct (slot 1) → 7/8, finished, final text.
    const w3 = await call(kvEnv, "POST", "/quiz-app-record", recordBody(3, 1));
    assert.equal(w3.body.score, 7);
    assert.equal(w3.body.finished, true);
    assert.match(w3.body.finalText, /جبت 7 من 8 درجة/);
    assert.equal(shafawyCalls.length, 4, "one grade post per word");
    assert.equal(shafawyCalls[3].score, 7);
    // Completion is shared: the app now reports already-done, and the
    // bot contract endpoint agrees.
    const done = await call(kvEnv, "GET", `/quiz-app?code=${CODE}&lesson=${LESSON}`);
    assert.equal(done.body.ok, false);
    assert.equal(done.body.error, "already-done");
    assert.equal(done.body.score, 7);
    assert.match(done.body.text, /خلصت اختبار الشفوي/);
    const blocked = await call(kvEnv, "POST", "/quiz-app-record", recordBody(3, 1));
    assert.equal(blocked.status, 400);
    assert.equal(blocked.body.error, "already-done");
    const blockedAnswer = await call(kvEnv, "POST", "/quiz-app-answer", { code: CODE, lessonId: LESSON, wordIndex: 0, chosen: 1 });
    assert.equal(blockedAnswer.body.error, "already-done");
  } finally {
    globalThis.fetch = realFetch;
  }
});
