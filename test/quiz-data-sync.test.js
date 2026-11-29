import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import worker, { UserStore } from "../src/index.js";
import {
  ORAL_QUIZ_LESSON_ID,
  quizWords,
  listQuizLessons,
  quizLessonForSync,
  saveQuizData,
} from "../src/oral-quiz.js";

const token = "test-token";
const secret = "test-secret-should-be-long-enough";
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret, GETCODE_REGISTRY_SECRET: "quiz-sync-secret" };

function makeOpusFixture(freq, duration = 0.6) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "quizsync-")), "one.ogg");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${duration}`,
    "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", file]);
  const buffer = readFileSync(file);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length);
}

function fakeKv() {
  const store = new Map();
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

// R2 stub: every bundled variant file is a tiny Opus fixture.
function r2Stub() {
  const fixtures = {};
  for (const w of quizWords()) for (const name of w.files) fixtures[name] = makeOpusFixture(300);
  return async (url) => {
    const name = String(url).split("/").pop();
    if (fixtures[name]) return new Response(fixtures[name], { status: 200 });
    return new Response("not found", { status: 404 });
  };
}

test("quiz sync: the lesson list includes the bundled trial lesson", async () => {
  const kv = fakeKv();
  const lessons = await listQuizLessons(storeCallOf(kv));
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].lessonId, ORAL_QUIZ_LESSON_ID);
  assert.equal(lessons[0].wordCount, 4);
});

test("quiz sync: the list also includes a /addquiz builder lesson from the DO", async () => {
  const kv = fakeKv();
  const sc = storeCallOf(kv);
  await saveQuizData(sc, "m_learn_l1_04", {
    lessonId: "m_learn_l1_04",
    lessonTitle: "المستوى الأول — الدرس الثاني",
    words: [{ word: "Ⲁⲃⲃⲁ", wordId: "w1", files: ["k0", "k1", "k2"], source: "do" }],
  });
  const lessons = await listQuizLessons(sc);
  assert.deepEqual(lessons.map((l) => l.lessonId).sort(), [ORAL_QUIZ_LESSON_ID, "m_learn_l1_04"]);
  assert.equal(lessons.find((l) => l.lessonId === "m_learn_l1_04").wordCount, 1);
});

test("quiz sync: a lesson ships with audio inlined as base64 (bundled + DO words)", async () => {
  const kv = fakeKv();
  const sc = storeCallOf(kv);
  // A DO word: audio lives in the DO as base64 under its audio keys.
  const ogg = makeOpusFixture(440);
  const b64 = Buffer.from(ogg).toString("base64");
  await sc({ op: "put", key: "oral:quiz-audio:m_learn_l1_04:w1:0", value: b64 });
  await sc({ op: "put", key: "oral:quiz-audio:m_learn_l1_04:w1:1", value: b64 });
  await sc({ op: "put", key: "oral:quiz-audio:m_learn_l1_04:w1:2", value: b64 });
  await saveQuizData(sc, "m_learn_l1_04", {
    lessonId: "m_learn_l1_04",
    lessonTitle: "المستوى الأول — الدرس الثاني",
    words: [{ word: "Ⲁⲃⲃⲁ", wordId: "w1", files: ["oral:quiz-audio:m_learn_l1_04:w1:0", "oral:quiz-audio:m_learn_l1_04:w1:1", "oral:quiz-audio:m_learn_l1_04:w1:2"], source: "do" }],
  });
  const builder = await quizLessonForSync(r2Stub(), sc, "m_learn_l1_04");
  assert.equal(builder.words.length, 1);
  assert.deepEqual(builder.words[0].files, [b64, b64, b64]);

  const bundled = await quizLessonForSync(r2Stub(), sc, ORAL_QUIZ_LESSON_ID);
  assert.equal(bundled.words.length, 4);
  for (const w of bundled.words) {
    assert.equal(w.files.length, 3);
    for (const f of w.files) {
      assert.equal(typeof f, "string");
      // A real Opus OGG: "OggS" magic after base64 decoding.
      assert.equal(Buffer.from(f, "base64").subarray(0, 4).toString("ascii"), "OggS");
    }
  }
  assert.equal(await quizLessonForSync(r2Stub(), sc, "m_learn_l9_99"), null);
});

test("quiz sync: GET /quiz-data needs the registry secret, lists lessons, serves one", async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  // The route fetches bundled audio from R2 through the global fetch:
  // stub it to the local fixtures so no live network is touched.
  const r2 = r2Stub();
  globalThis.fetch = r2;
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
  assert.equal(listBody.lessons[0].lessonId, ORAL_QUIZ_LESSON_ID);

  const one = await worker.fetch(new Request(`${url}?lesson=${ORAL_QUIZ_LESSON_ID}`, {
    method: "GET", headers: { authorization: "Bearer quiz-sync-secret" },
  }), kvEnv, {});
  const oneBody = await one.json();
  assert.equal(oneBody.ok, true);
  assert.equal(oneBody.lesson.words.length, 4);

  const missing = await worker.fetch(new Request(`${url}?lesson=m_learn_l9_99`, {
    method: "GET", headers: { authorization: "Bearer quiz-sync-secret" },
  }), kvEnv, {});
  assert.deepEqual(await missing.json(), { ok: false, error: "no-lesson" });
});
