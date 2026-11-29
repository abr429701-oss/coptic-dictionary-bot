import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import worker, { UserStore } from "../src/index.js";
import { bytesToBase64, base64ToBytes, loadQuizLesson, quizDataKey, quizAudioKey, quizLessonCompleted, quizAlreadyDoneText, formatQuizResults } from "../src/oral-quiz.js";
import {
  ORAL_QUIZ_EDIT_REPLACE_BUTTON,
  ORAL_QUIZ_EDIT_DELETE_BUTTON,
  ORAL_QUIZ_EDIT_DONE_BUTTON,
  ORAL_QUIZ_EDIT_CONFIRM_DELETE_BUTTON,
  ORAL_QUIZ_EDIT_KEEP_BUTTON,
  oralQuizLessonOptions,
  slotFromLabel,
  buildWordPickerKeyboard,
} from "../src/oral-quiz-builder.js";

const token = "test-token";
const secret = "test-secret-should-be-long-enough";
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret };
const ADMIN = 813894692;
const STUDENT = 111222333;
const STUDENT2 = 444555666;
const L104 = "m_learn_l1_04";
const L103 = "m_learn_l1_03";

let hasFfmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { hasFfmpeg = false; }

function makeOpusFixture(seconds = 1.2, freq = 440) {
  const dir = mkdtempSync(path.join(tmpdir(), "oral-quiz-manage-"));
  const out = path.join(dir, "voice.ogg");
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${seconds}`, "-c:a", "libopus", "-b:a", "16k", "-ar", "48000", "-ac", "1", out], { stdio: "ignore" });
  return new Uint8Array(readFileSync(out)).buffer;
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

let pollSeq = 0;
function fakeTelegramApi(calls, downloads, r2Fixture) {
  globalThis.fetch = async (url, options = {}) => {
    const urlStr = String(url);
    if (urlStr.includes("/file/bot")) {
      const fileId = decodeURIComponent(urlStr.split("/").pop().replace(/\.ogg$/u, ""));
      const buf = downloads[fileId];
      if (!buf) return new Response("Not found", { status: 404 });
      return new Response(buf, { headers: { "content-type": "audio/ogg" } });
    }
    if (urlStr.startsWith("https://pub-e39b5be260724e0ea1bbf6a7db089987.r2.dev/")) {
      if (!r2Fixture) return new Response("Not found", { status: 404 });
      return new Response(r2Fixture, { headers: { "content-type": "audio/ogg" } });
    }
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    calls.push({ url: urlStr, options, payload });
    if (urlStr.endsWith("/getFile")) {
      return Response.json({ ok: true, result: { file_path: `voices/${payload.file_id}.ogg` } });
    }
    if (urlStr.endsWith("/sendPoll")) {
      pollSeq += 1;
      return Response.json({ ok: true, result: { message_id: 900 + pollSeq, poll: { id: `poll-${pollSeq}` } } });
    }
    if (urlStr.endsWith("/sendVoice")) {
      return Response.json({ ok: true, result: { message_id: 800, voice: { file_id: "sent-quiz-voice" } } });
    }
    return Response.json({ ok: true, result: { message_id: 900 } });
  };
}

function updateRequest(update, headers = {}) {
  return new Request("https://bot.test/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret, ...headers },
    body: JSON.stringify(update),
  });
}

async function drive(envWithKv, update, downloads = {}, r2Fixture = null) {
  const calls = [];
  fakeTelegramApi(calls, downloads, r2Fixture);
  await worker.fetch(updateRequest(update), envWithKv);
  return calls;
}

async function say(envWithKv, userId, text, downloads = {}, r2Fixture = null) {
  return drive(envWithKv, { message: { text, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Test" } } }, downloads, r2Fixture);
}

async function sendVoice(envWithKv, userId, voice, downloads = {}, r2Fixture = null) {
  return drive(envWithKv, { message: { voice, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Test" } } }, downloads, r2Fixture);
}

const sent = (calls) => calls.filter((c) => c.url.endsWith("/sendMessage")).map((c) => c.payload);
const sentTexts = (calls) => sent(calls).map((p) => p.text).join("\n");
const polls = (calls) => calls.filter((c) => c.url.endsWith("/sendPoll")).map((c) => c.payload);
const voices = (calls) => calls.filter((c) => c.url.endsWith("/sendVoice"));


function kvEnv(kv) {
  return { ...env, USERS: kv };
}

function seedUser(kv, userId, extra = {}) {
  kv.store.set(`user:${userId}`, { name: userId === ADMIN ? "Admin Test" : "Student Test", registeredAt: "2026-11-28T00:00:00.000Z", lastLessonId: L104, ...extra });
}

function seedQuizRecord(kv, lessonId, words) {
  kv.store.set(quizDataKey(lessonId), { lessonId, lessonTitle: "test", words });
}

function seedDoWord(kv, lessonId, wordId, fixture) {
  const b64 = bytesToBase64(new Uint8Array(fixture));
  const keys = [0, 1, 2].map((slot) => quizAudioKey(lessonId, wordId, slot));
  for (const key of keys) kv.store.set(key, b64);
  return keys;
}

function seedResult(kv, userId, name, lessonId, score, total) {
  kv.store.set(`oral:quiz:${userId}`, {
    userId: String(userId), name,
    lessons: { [lessonId]: { score, total, marks: {}, attempts: 1, at: "2026-11-29T05:00:00.000Z" } },
  });
}

function lessonLabel(id) {
  return oralQuizLessonOptions().find((o) => o.id === id).label;
}

function editState(kv, userId = ADMIN) {
  return kv.store.get(`user:${userId}`)?.oralQuizEdit;
}

test("one attempt: quizLessonCompleted reads the saved grade, null when never finished", async () => {
  const kv = fakeKv();
  const store = (payload) => kv.object.fetch(new Request("https://store.test/", { method: "POST", body: JSON.stringify(payload) })).then((r) => r.json());
  seedResult(kv, STUDENT, "Student Test", L104, 6, 8);
  assert.deepEqual(await quizLessonCompleted(store, STUDENT, L104), { score: 6, total: 8 });
  assert.equal(await quizLessonCompleted(store, STUDENT, L103), null);
  assert.equal(await quizLessonCompleted(store, STUDENT2, L104), null);
});

test("one attempt: the admin retakes freely (exempt), the student still hears nothing from /oralquiz in the trial", async () => {
  const fixture = makeOpusFixture(1.2, 440);
  const kv = fakeKv();
  seedUser(kv, ADMIN);
  seedUser(kv, STUDENT);
  seedResult(kv, ADMIN, "Admin Test", L104, 6, 8);
  seedQuizRecord(kv, L104, [
    { word: "Ⲁⲃⲁ", wordId: "w1", files: seedDoWord(kv, L104, "w1", fixture), source: "do" },
  ]);
  const adminCalls = await say(kvEnv(kv), ADMIN, "/oralquiz");
  assert.equal(polls(adminCalls).length, 1);
  assert.equal(voices(adminCalls).length, 3);
  const studentCalls = await say(kvEnv(kv), STUDENT, "/oralquiz");
  assert.equal(studentCalls.length, 0);
});

test("already-done text names the lesson and the saved grade", () => {
  const text = quizAlreadyDoneText("الدرس الرابع", 6, 8);
  assert.match(text, /الدرس الرابع/);
  assert.match(text, /6 من 8/);
  assert.match(text, /مرة واحدة/);
});

test("grades: formatQuizResults lists every student and lesson, empty when none", () => {
  assert.match(formatQuizResults([], (id) => id), /لسه مفيش حد/);
  const entries = [
    { key: "oral:quiz:111", value: { name: "أحمد", lessons: { [L104]: { score: 6, total: 8 } } } },
    { key: "oral:quiz:222", value: { name: "منى", lessons: { [L103]: { score: 8, total: 8 } } } },
  ];
  const text = formatQuizResults(entries, (id) => (id === L104 ? "الدرس الرابع" : "الدرس الاول"));
  assert.match(text, /أحمد/);
  assert.match(text, /الدرس الرابع.*6\/8/);
  assert.match(text, /منى/);
  assert.match(text, /الدرس الاول.*8\/8/);
});

test("grades: /quizresults lists saved grades to the admin, nothing to a student", async () => {
  const kv = fakeKv();
  seedUser(kv, ADMIN);
  seedUser(kv, STUDENT);
  seedResult(kv, STUDENT, "Student Test", L104, 6, 8);
  const adminCalls = await say(kvEnv(kv), ADMIN, "/quizresults");
  assert.match(sentTexts(adminCalls), /Student Test/);
  assert.match(sentTexts(adminCalls), /6\/8/);
  const studentCalls = await say(kvEnv(kv), STUDENT, "/quizresults");
  assert.equal(studentCalls.length, 0);
});

test("grades: /quizresults on an empty store says nobody finished yet", async () => {
  const kv = fakeKv();
  seedUser(kv, ADMIN);
  const calls = await say(kvEnv(kv), ADMIN, "/quizresults");
  assert.match(sentTexts(calls), /لسه مفيش حد/);
});

test("edit: /editquiz is silent for a student", async () => {
  const kv = fakeKv();
  seedUser(kv, STUDENT);
  const calls = await say(kvEnv(kv), STUDENT, "/editquiz");
  assert.equal(calls.length, 0);
});

test("edit: replace keeps the slot's role — a new wrong voice stays wrong, the correct voice is untouched", async () => {
  if (!hasFfmpeg) { console.log("skip: ffmpeg missing"); return; }
  const oldFixture = makeOpusFixture(1.2, 440);
  const newFixture = makeOpusFixture(1.2, 880);
  const kv = fakeKv();
  seedUser(kv, ADMIN);
  seedQuizRecord(kv, L104, [
    { word: "Ⲁⲃⲁ", wordId: "w1", files: seedDoWord(kv, L104, "w1", oldFixture), source: "do" },
    { word: "Ⲥⲁⲛ", wordId: "w2", files: seedDoWord(kv, L104, "w2", oldFixture), source: "do" },
  ]);
  await say(kvEnv(kv), ADMIN, "/editquiz");
  await say(kvEnv(kv), ADMIN, lessonLabel(L104));
  assert.equal(editState(kv).step, "word");
  await say(kvEnv(kv), ADMIN, "Ⲁⲃⲁ");
  assert.equal(editState(kv).step, "action");
  await say(kvEnv(kv), ADMIN, ORAL_QUIZ_EDIT_REPLACE_BUTTON);
  assert.equal(editState(kv).step, "slot");
  const slotCalls = await say(kvEnv(kv), ADMIN, "التانية");
  assert.match(sentTexts(slotCalls), /ابعت النطق الجديد \(التانية\)/);
  assert.equal(editState(kv).step, "voice");
  assert.equal(editState(kv).slot, 1);
  const replaceCalls = await sendVoice(kvEnv(kv), ADMIN, { file_id: "new-voice", duration: 3.0, file_size: 5000 }, { "new-voice": newFixture });
  assert.match(sentTexts(replaceCalls), /اتبدّل النطق التانية لكلمة Ⲁⲃⲁ/);
  assert.equal(editState(kv).step, "word");
  const oldB64 = bytesToBase64(new Uint8Array(oldFixture));
  const newB64 = bytesToBase64(new Uint8Array(newFixture));
  assert.equal(kv.store.get(quizAudioKey(L104, "w1", 1)), newB64);
  assert.equal(kv.store.get(quizAudioKey(L104, "w1", 0)), oldB64);
  const record = kv.store.get(quizDataKey(L104));
  assert.equal(record.words[0].source, "do");
  assert.equal(record.words.length, 2);
});

test("edit: delete removes the whole word and its 3 audio keys", async () => {
  if (!hasFfmpeg) { console.log("skip: ffmpeg missing"); return; }
  const fixture = makeOpusFixture(1.2, 440);
  const kv = fakeKv();
  seedUser(kv, ADMIN);
  seedQuizRecord(kv, L104, [
    { word: "Ⲁⲃⲁ", wordId: "w1", files: seedDoWord(kv, L104, "w1", fixture), source: "do" },
    { word: "Ⲥⲁⲛ", wordId: "w2", files: seedDoWord(kv, L104, "w2", fixture), source: "do" },
  ]);
  await say(kvEnv(kv), ADMIN, "/editquiz");
  await say(kvEnv(kv), ADMIN, lessonLabel(L104));
  await say(kvEnv(kv), ADMIN, "Ⲥⲁⲛ");
  await say(kvEnv(kv), ADMIN, ORAL_QUIZ_EDIT_DELETE_BUTTON);
  assert.equal(editState(kv).step, "confirm");
  const confirmCalls = await say(kvEnv(kv), ADMIN, ORAL_QUIZ_EDIT_KEEP_BUTTON);
  assert.match(sentTexts(confirmCalls), /عايز تعمل إيه/);
  assert.equal(editState(kv).step, "action");
  await say(kvEnv(kv), ADMIN, ORAL_QUIZ_EDIT_DELETE_BUTTON);
  const deleteCalls = await say(kvEnv(kv), ADMIN, ORAL_QUIZ_EDIT_CONFIRM_DELETE_BUTTON);
  assert.match(sentTexts(deleteCalls), /اتحذفت كلمة Ⲥⲁⲛ/);
  assert.equal(editState(kv).step, "word");
  const record = kv.store.get(quizDataKey(L104));
  assert.equal(record.words.length, 1);
  assert.equal(record.words[0].word, "Ⲁⲃⲁ");
  for (let slot = 0; slot < 3; slot += 1) assert.equal(kv.store.get(quizAudioKey(L104, "w2", slot)), undefined);
  for (let slot = 0; slot < 3; slot += 1) assert.ok(kv.store.get(quizAudioKey(L104, "w1", slot)));
});

test("edit: replacing a bundled (R2) word materializes it to the DO and keeps the other words on R2", async () => {
  if (!hasFfmpeg) { console.log("skip: ffmpeg missing"); return; }
  const r2Fixture = makeOpusFixture(1.2, 440);
  const newFixture = makeOpusFixture(1.2, 880);
  const kv = fakeKv();
  seedUser(kv, ADMIN);
  await say(kvEnv(kv), ADMIN, "/editquiz", {}, r2Fixture);
  await say(kvEnv(kv), ADMIN, lessonLabel(L103), {}, r2Fixture);
  await say(kvEnv(kv), ADMIN, "Ⲁⲧ", {}, r2Fixture);
  await say(kvEnv(kv), ADMIN, ORAL_QUIZ_EDIT_REPLACE_BUTTON, {}, r2Fixture);
  const slotCalls = await say(kvEnv(kv), ADMIN, "الأولى ✅ الصح", {}, r2Fixture);
  assert.match(sentTexts(slotCalls), /هو الصح/);
  const replaceCalls = await sendVoice(kvEnv(kv), ADMIN, { file_id: "new-voice", duration: 3.0, file_size: 5000 }, { "new-voice": newFixture }, r2Fixture);
  assert.match(sentTexts(replaceCalls), /اتبدّل النطق الأولى لكلمة Ⲁⲧ/);
  const record = kv.store.get(quizDataKey(L103));
  assert.equal(record.words.length, 4);
  const edited = record.words.find((w) => w.word === "Ⲁⲧ");
  assert.equal(edited.source, "do");
  assert.equal(kv.store.get(quizAudioKey(L103, edited.wordId, 0)), bytesToBase64(new Uint8Array(newFixture)));
  const others = record.words.filter((w) => w.word !== "Ⲁⲧ");
  assert.ok(others.every((w) => w.source === "r2"));
  assert.ok(others.every((w) => w.files.every((f) => f.endsWith(".ogg"))));
  // The mixed record still loads: the edited word from the DO, the rest from R2.
  const store = (payload) => kv.object.fetch(new Request("https://store.test/", { method: "POST", body: JSON.stringify(payload) })).then((r) => r.json());
  const lesson = await loadQuizLesson(store, L103);
  assert.equal(lesson.words.length, 4);
  assert.equal(lesson.words.find((w) => w.word === "Ⲁⲧ").source, "do");
  assert.equal(lesson.words.find((w) => w.word === "Ⲧⲁ").source, "r2");
});

test("edit: /cancel clears the edit state", async () => {
  const kv = fakeKv();
  seedUser(kv, ADMIN);
  seedQuizRecord(kv, L104, [{ word: "Ⲁⲃⲁ", wordId: "w1", files: ["k0", "k1", "k2"], source: "do" }]);
  await say(kvEnv(kv), ADMIN, "/editquiz");
  await say(kvEnv(kv), ADMIN, lessonLabel(L104));
  assert.equal(editState(kv).step, "word");
  const calls = await say(kvEnv(kv), ADMIN, "/cancel");
  assert.match(sentTexts(calls), /تم إلغاء تعديل اختبار الشفوي/);
  assert.equal(editState(kv), undefined);
});

test("edit: slot labels map to the right slot, correct first", () => {
  assert.equal(slotFromLabel("الأولى ✅ الصح"), 0);
  assert.equal(slotFromLabel("التانية"), 1);
  assert.equal(slotFromLabel("التالتة"), 2);
  const kb = buildWordPickerKeyboard([{ word: "Ⲁⲃⲁ" }, { word: "Ⲥⲁⲛ" }]);
  assert.deepEqual(kb.keyboard[0].map((b) => b.text), ["Ⲁⲃⲁ", "Ⲥⲁⲛ"]);
  assert.deepEqual(kb.keyboard[1].map((b) => b.text), [ORAL_QUIZ_EDIT_DONE_BUTTON]);
});
