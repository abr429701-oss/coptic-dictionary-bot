import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import worker, { UserStore } from "../src/index.js";
import {
  ORAL_QUIZ_LESSON_ID,
  listQuizLessons,
  quizLessonForSync,
  saveQuizData,
  quizAudioKey,
} from "../src/oral-quiz.js";

const token = "test-token";
const secret = "test-secret-should-be-long-enough";
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret, GETCODE_REGISTRY_SECRET: "quiz-sync-secret" };

let hasFfmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { hasFfmpeg = false; }

function makeOpusFixture(freq, duration = 0.6) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "quizsync-")), "one.ogg");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${duration}`,
    "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", file]);
  const buffer = readFileSync(file);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length);
}

function fakeKv() {
  const store = new Map();
  store.set("pro:weekly:last", Date.now()); // suppress the weekly-summary tick in quiz tests
  const storage = {
    get: async (key) => store.get(key),
    put: async (key, value) => { store.set(key, value); },
    delete: async (key) => store.delete(key),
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
    get: () => ({
      fetch: (url, options) => object.fetch(new Request(url, options)),
    }),
  };
}

const storeCallOf = (kv) => (payload) => kv.object.fetch(new Request("https://do.local/", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
})).then((r) => r.json());

test("quiz sync: the lesson list is empty when no lesson was re-recorded", async () => {
  const kv = fakeKv();
  const lessons = await listQuizLessons(storeCallOf(kv));
  assert.deepEqual(lessons, [], "the obsolete bundle never lists");
});

test("quiz sync: the list includes a /addquiz builder lesson from the DO, and skips old-shape records", async () => {
  const kv = fakeKv();
  const sc = storeCallOf(kv);
  await saveQuizData(sc, "m_learn_l1_04", {
    lessonId: "m_learn_l1_04",
    lessonTitle: "المستوى الأول — الدرس الثاني",
    words: [{ word: "Ⲁⲃⲃⲁ", wordId: "w1", audio: "oral:quiz-audio:m_learn_l1_04:w1", correctSlot: 2 }],
  });
  // An old 3-file record for L1_03 must not list: it has no valid words.
  await saveQuizData(sc, ORAL_QUIZ_LESSON_ID, {
    lessonId: ORAL_QUIZ_LESSON_ID,
    lessonTitle: "الدرس الاول",
    words: [{ word: "Ⲁⲧ", wordId: "w0", files: ["a.ogg", "b.ogg", "c.ogg"], source: "r2" }],
  });
  const lessons = await listQuizLessons(sc);
  assert.deepEqual(lessons.map((l) => l.lessonId), ["m_learn_l1_04"]);
  assert.equal(lessons[0].wordCount, 1);
});

test("quiz sync: a lesson ships with one base64 audio + correctSlot per word", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const sc = storeCallOf(kv);
  const ogg = makeOpusFixture(440);
  const b64 = Buffer.from(ogg).toString("base64");
  await sc({ op: "put", key: quizAudioKey("m_learn_l1_04", "w1"), value: b64 });
  await saveQuizData(sc, "m_learn_l1_04", {
    lessonId: "m_learn_l1_04",
    lessonTitle: "المستوى الأول — الدرس الثاني",
    words: [{ word: "Ⲁⲃⲃⲁ", wordId: "w1", audio: quizAudioKey("m_learn_l1_04", "w1"), correctSlot: 2 }],
  });
  const lesson = await quizLessonForSync(sc, "m_learn_l1_04");
  assert.equal(lesson.words.length, 1);
  assert.equal(lesson.words[0].audio, b64);
  assert.equal(Buffer.from(lesson.words[0].audio, "base64").subarray(0, 4).toString("ascii"), "OggS");
  assert.equal(lesson.words[0].correctSlot, 2);
  assert.equal(await quizLessonForSync(sc, ORAL_QUIZ_LESSON_ID), null, "old-shape record syncs as no lesson");
  assert.equal(await quizLessonForSync(sc, "m_learn_l9_99"), null);
});

test("quiz sync: GET /quiz-data needs the registry secret, lists lessons, serves one", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  const sc = storeCallOf(kv);
  const ogg = makeOpusFixture(440);
  const b64 = Buffer.from(ogg).toString("base64");
  await sc({ op: "put", key: quizAudioKey("m_learn_l1_04", "w1"), value: b64 });
  await saveQuizData(sc, "m_learn_l1_04", {
    lessonId: "m_learn_l1_04",
    lessonTitle: "المستوى الأول — الدرس الثاني",
    words: [{ word: "Ⲁⲃⲃⲁ", wordId: "w1", audio: quizAudioKey("m_learn_l1_04", "w1"), correctSlot: 2 }],
  });
  const url = "https://coptic-dictionary-bot.abr429701.workers.dev/quiz-data";
  const noAuth = await worker.fetch(new Request(url, { method: "GET" }), kvEnv, {});
  assert.equal(noAuth.status, 401);

  const list = await worker.fetch(new Request(url, {
    method: "GET", headers: { authorization: "Bearer quiz-sync-secret" },
  }), kvEnv, {});
  assert.equal(list.status, 200);
  const listBody = await list.json();
  assert.equal(listBody.ok, true);
  assert.equal(listBody.lessons.length, 1);
  assert.equal(listBody.lessons[0].lessonId, "m_learn_l1_04");

  const one = await worker.fetch(new Request(`${url}?lesson=m_learn_l1_04`, {
    method: "GET", headers: { authorization: "Bearer quiz-sync-secret" },
  }), kvEnv, {});
  const oneBody = await one.json();
  assert.equal(oneBody.ok, true);
  assert.equal(oneBody.lesson.words.length, 1);
  assert.equal(oneBody.lesson.words[0].audio, b64);
  assert.equal(oneBody.lesson.words[0].correctSlot, 2);

  const missing = await worker.fetch(new Request(`${url}?lesson=m_learn_l9_99`, {
    method: "GET", headers: { authorization: "Bearer quiz-sync-secret" },
  }), kvEnv, {});
  assert.deepEqual(await missing.json(), { ok: false, error: "no-lesson" });
});
