// Shared cross-bot quiz state contract (2026-11-29): the endpoints
// WhatsApp + Messenger build against — GET/POST /quiz-progress and
// POST /quiz-done, keyed by student CODE, Bearer GETCODE_REGISTRY_SECRET.
// DO keys: oral:shared-progress:<code>:<lessonId> and
// oral:shared-done:<code>:<lessonId>.
import test from "node:test";
import assert from "node:assert/strict";
import worker, { UserStore } from "../src/index.js";
import {
  getSharedQuizState,
  saveSharedQuizProgress,
  saveSharedQuizDone,
  sharedQuizProgressKey,
  sharedQuizDoneKey,
} from "../src/oral-quiz.js";

const token = "test-token";
const secret = "test-secret-should-be-long-enough";
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret, GETCODE_REGISTRY_SECRET: "quiz-shared-secret" };
const CODE = "85967151";
const LESSON = "m_learn_l1_03";
const BASE = "https://coptic-dictionary-bot.abr429701.workers.dev";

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

const auth = { authorization: "Bearer quiz-shared-secret" };

async function call(kvEnv, method, path, body = undefined) {
  const init = { method, headers: { ...auth } };
  if (body !== undefined) { init.headers["content-type"] = "application/json"; init.body = JSON.stringify(body); }
  const res = await worker.fetch(new Request(`${BASE}${path}`, init), kvEnv, {});
  return { status: res.status, body: await res.json() };
}

test("shared helpers: keys, save progress, read both halves, done clears progress", async () => {
  const kv = fakeKv();
  const sc = storeCallOf(kv);
  assert.equal(sharedQuizProgressKey(CODE, LESSON), `oral:shared-progress:${CODE}:${LESSON}`);
  assert.equal(sharedQuizDoneKey(CODE, LESSON), `oral:shared-done:${CODE}:${LESSON}`);
  assert.deepEqual(await getSharedQuizState(sc, CODE, LESSON), { done: null, progress: null });
  assert.equal((await getSharedQuizState(sc, "", LESSON)).done, null, "no code → no shared state");
  assert.equal(await saveSharedQuizProgress(sc, CODE, LESSON, { wordIndex: -1, marks: [], score: 0, total: 8 }), null);

  const progress = await saveSharedQuizProgress(sc, CODE, LESSON, {
    wordIndex: 2,
    marks: [{ poll: 1, record: 1 }, { poll: 0, record: 1 }],
    score: 3,
    total: 8,
  });
  assert.equal(progress.wordIndex, 2);
  assert.equal(progress.score, 3);
  assert.ok(progress.updatedAt);
  const state = await getSharedQuizState(sc, CODE, LESSON);
  assert.equal(state.done, null);
  assert.equal(state.progress.wordIndex, 2);
  assert.deepEqual(state.progress.marks, [{ poll: 1, record: 1 }, { poll: 0, record: 1 }]);

  const done = await saveSharedQuizDone(sc, CODE, LESSON, { score: 7, total: 8 });
  assert.equal(done.score, 7);
  assert.ok(done.at);
  const after = await getSharedQuizState(sc, CODE, LESSON);
  assert.equal(after.done.score, 7);
  assert.equal(after.progress, null, "completion clears the in-progress record");
  assert.equal(kv.store.get(sharedQuizProgressKey(CODE, LESSON)), undefined);
});

test("GET /quiz-progress: 401 without the Bearer, empty state, then the saved progress", async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  const noAuth = await worker.fetch(new Request(`${BASE}/quiz-progress?code=${CODE}&lesson=${LESSON}`, { method: "GET" }), kvEnv, {});
  assert.equal(noAuth.status, 401);

  const empty = await call(kvEnv, "GET", `/quiz-progress?code=${CODE}&lesson=${LESSON}`);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { ok: true, found: false, completed: null, progress: null });

  const bad = await call(kvEnv, "GET", "/quiz-progress?lesson=m_learn_l1_03");
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "bad-input");

  const sc = storeCallOf(kv);
  await saveSharedQuizProgress(sc, CODE, LESSON, { wordIndex: 1, marks: [{ poll: 1, record: 1 }], score: 2, total: 8 });
  const found = await call(kvEnv, "GET", `/quiz-progress?code=${CODE}&lesson=${LESSON}`);
  assert.equal(found.body.found, true);
  assert.equal(found.body.completed, null);
  assert.equal(found.body.progress.wordIndex, 1);
  assert.equal(found.body.progress.score, 2);
});

test("POST /quiz-progress saves progress; POST /quiz-done completes and clears it", async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  const noAuth = await worker.fetch(new Request(`${BASE}/quiz-progress`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: CODE, lessonId: LESSON, wordIndex: 1, marks: [], score: 0, total: 8 }),
  }), kvEnv, {});
  assert.equal(noAuth.status, 401);

  const saved = await call(kvEnv, "POST", "/quiz-progress", {
    code: CODE, lessonId: LESSON, wordIndex: 2,
    marks: [{ poll: 1, record: 1 }, { poll: 0, record: 1 }], score: 3, total: 8,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ok, true);
  assert.equal(saved.body.progress.wordIndex, 2);
  assert.equal(kv.store.get(sharedQuizProgressKey(CODE, LESSON)).score, 3);

  const badWord = await call(kvEnv, "POST", "/quiz-progress", {
    code: CODE, lessonId: LESSON, wordIndex: -1, marks: [], score: 0, total: 8,
  });
  assert.equal(badWord.status, 400);

  const done = await call(kvEnv, "POST", "/quiz-done", { code: CODE, lessonId: LESSON, score: 7, total: 8 });
  assert.equal(done.status, 200);
  assert.equal(done.body.ok, true);
  assert.equal(done.body.done.score, 7);
  assert.equal(kv.store.get(sharedQuizProgressKey(CODE, LESSON)), undefined, "progress cleared on completion");

  const read = await call(kvEnv, "GET", `/quiz-progress?code=${CODE}&lesson=${LESSON}`);
  assert.equal(read.body.found, true);
  assert.equal(read.body.completed.score, 7);
  assert.equal(read.body.progress, null);

  const badDone = await call(kvEnv, "POST", "/quiz-done", { code: CODE, lessonId: LESSON, score: "x", total: 8 });
  assert.equal(badDone.status, 400);
  const getOnDone = await call(kvEnv, "GET", "/quiz-done");
  assert.equal(getOnDone.status, 405);
});
