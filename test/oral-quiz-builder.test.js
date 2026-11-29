import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import worker, { UserStore } from "../src/index.js";
import { bytesToBase64, base64ToBytes, loadQuizLesson, quizDataKey, quizAudioKey } from "../src/oral-quiz.js";
import {
  ORAL_QUIZ_BUILD_MORE_BUTTON,
  ORAL_QUIZ_BUILD_DONE_BUTTON,
  oralQuizLessonOptions,
  buildLessonPickerKeyboard,
  orderAudioKeys,
  appendQuizWord,
} from "../src/oral-quiz-builder.js";

const token = "test-token";
const secret = "test-secret-should-be-long-enough";
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret };
const ADMIN = 813894692;
const STUDENT = 111222333;

let hasFfmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { hasFfmpeg = false; }

function makeOpusFixture(seconds = 1.2) {
  const dir = mkdtempSync(path.join(tmpdir(), "oral-quiz-builder-"));
  const out = path.join(dir, "voice.ogg");
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:a", "libopus", "-b:a", "16k", "-ar", "48000", "-ac", "1", out], { stdio: "ignore" });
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

// One fixture per uploaded voice file_id, so the builder's getFile +
// download round-trip returns real Ogg bytes the quiz can send back.
let pollSeq = 0;
function fakeTelegramApi(calls, downloads) {
  globalThis.fetch = async (url, options = {}) => {
    const urlStr = String(url);
    if (urlStr.includes("/file/bot")) {
      const fileId = decodeURIComponent(urlStr.split("/").pop().replace(/\.ogg$/u, ""));
      const buf = downloads[fileId];
      if (!buf) return new Response("Not found", { status: 404 });
      return new Response(buf, { headers: { "content-type": "audio/ogg" } });
    }
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    calls.push({ url: urlStr, options, payload });
    if (urlStr.endsWith("/getFile")) {
      return Response.json({ ok: true, result: { file_path: `voices/${payload.file_id}.ogg` } });
    }
    if (urlStr.endsWith("/sendPoll")) {
      pollSeq += 1;
      // Real Telegram shape: sendPoll returns a Message; the poll id is
      // result.poll.id (a Message has message_id, not id). A stub with
      // result.id hides the live bug fixed 29 Nov 05:06.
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

async function drive(envWithKv, update, downloads = {}) {
  const calls = [];
  fakeTelegramApi(calls, downloads);
  await worker.fetch(updateRequest(update), envWithKv);
  return calls;
}

async function say(envWithKv, userId, text, downloads = {}) {
  return drive(envWithKv, { message: { text, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Test" } } }, downloads);
}

async function sendVoice(envWithKv, userId, voice, downloads = {}) {
  return drive(envWithKv, { message: { voice, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Test" } } }, downloads);
}

async function vote(envWithKv, userId, pollId, option) {
  return drive(envWithKv, { poll_answer: { poll_id: pollId, user: { id: userId }, option_ids: [option] } });
}

const sent = (calls) => calls.filter((c) => c.url.endsWith("/sendMessage")).map((c) => c.payload);
const sentTexts = (calls) => sent(calls).map((p) => p.text).join("\n");
const polls = (calls) => calls.filter((c) => c.url.endsWith("/sendPoll")).map((c) => c.payload);
const voices = (calls) => calls.filter((c) => c.url.endsWith("/sendVoice"));
const voiceCaptions = (calls) => voices(calls).map((c) => c.payload.caption);

function seedAdmin(kv, extra = {}) {
  kv.store.set(`user:${ADMIN}`, { name: "Admin Test", registeredAt: "2026-11-28T00:00:00.000Z", lastLessonId: "m_learn_l1_03", ...extra });
}

function buildState(kv, userId = ADMIN) {
  return kv.store.get(`user:${userId}`)?.oralQuizBuild;
}

function quizState(kv, userId = ADMIN) {
  return kv.store.get(`user:${userId}`)?.oralQuiz;
}

// --- pure helpers ----------------------------------------------------------

test("builder lessons: the 15 lessons with an oral paper, each with a label", () => {
  const options = oralQuizLessonOptions();
  assert.equal(options.length, 15);
  assert.ok(options.every((o) => o.id && o.label));
  assert.equal(new Set(options.map((o) => o.id)).size, 15);
  assert.equal(new Set(options.map((o) => o.label)).size, 15);
  const keyboard = buildLessonPickerKeyboard();
  assert.ok(keyboard.keyboard.length >= 8);
});

test("orderAudioKeys puts the picked correct voice first", () => {
  assert.deepEqual(orderAudioKeys(["a", "b", "c"], 0), ["a", "b", "c"]);
  assert.deepEqual(orderAudioKeys(["a", "b", "c"], 1), ["b", "a", "c"]);
  assert.deepEqual(orderAudioKeys(["a", "b", "c"], 2), ["c", "a", "b"]);
});

test("base64 round-trips binary audio", () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 255, 128, 64]);
  assert.deepEqual(base64ToBytes(bytesToBase64(bytes)), bytes);
});

test("loadQuizLesson falls back to the bundled trial lesson only for L1_03", async () => {
  const storeCall = async () => ({ value: null });
  const trial = await loadQuizLesson(storeCall, "m_learn_l1_03");
  assert.equal(trial.words.length, 4);
  assert.ok(trial.words.every((w) => w.source === "r2"));
  const other = await loadQuizLesson(storeCall, "m_learn_l1_04");
  assert.equal(other.words.length, 0);
});

test("appendQuizWord round-trips through the DO store", async () => {
  const kv = fakeKv();
  const storeCall = (payload) => kv.object.fetch(new Request("https://user-store/", { method: "POST", body: JSON.stringify(payload) })).then((r) => r.json());
  const record = await appendQuizWord(storeCall, "m_learn_l1_04", "L1 — الدرس الثاني", "Ⲭⲁ", "w1", ["k0", "k1", "k2"]);
  assert.equal(record.words.length, 1);
  assert.equal(record.words[0].word, "Ⲭⲁ");
  const loaded = await loadQuizLesson(storeCall, "m_learn_l1_04");
  assert.equal(loaded.words.length, 1);
  assert.equal(loaded.words[0].source, "do");
  assert.deepEqual(loaded.words[0].files, ["k0", "k1", "k2"]);
  assert.equal(kv.store.get(quizDataKey("m_learn_l1_04")).words.length, 1);
});

// --- end to end through the webhook ----------------------------------------

test("/addquiz builds a 2-word quiz on L1_04 and the quiz plays it back", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv, { lastLessonId: "m_learn_l1_04" });
  const lesson = oralQuizLessonOptions()[1]; // L1_04, not the trial lesson
  assert.equal(lesson.id, "m_learn_l1_04");
  const downloads = {};
  for (let i = 1; i <= 6; i += 1) downloads[`v${i}`] = makeOpusFixture(1.2 + i * 0.1);

  // Start the builder and pick the lesson.
  const startCalls = await say(kvEnv, ADMIN, "/addquiz");
  assert.match(sentTexts(startCalls), /اختار الدرس/);
  assert.equal(buildState(kv).step, "lesson");
  const pickCalls = await say(kvEnv, ADMIN, lesson.label);
  assert.match(sentTexts(pickCalls), /ابعت الكلمة بالقبطي/);
  assert.equal(buildState(kv).step, "word");
  assert.equal(buildState(kv).lessonId, "m_learn_l1_04");

  // Word 1: Ⲭⲁ — 3 voices, correct is the SECOND one (التانية).
  await say(kvEnv, ADMIN, "Ⲭⲁ");
  assert.equal(buildState(kv).step, "voice1");
  await sendVoice(kvEnv, ADMIN, { file_id: "v1", duration: 4, file_size: 5000 }, downloads);
  assert.equal(buildState(kv).step, "voice2");
  await sendVoice(kvEnv, ADMIN, { file_id: "v2", duration: 4, file_size: 5000 }, downloads);
  assert.equal(buildState(kv).step, "voice3");
  const v3Calls = await sendVoice(kvEnv, ADMIN, { file_id: "v3", duration: 4, file_size: 5000 }, downloads);
  assert.equal(buildState(kv).step, "correct");
  assert.match(sentTexts(v3Calls), /أنهي واحد في التلاتة هو النطق الصح/);
  const correctCalls = await say(kvEnv, ADMIN, "التانية");
  assert.match(sentTexts(correctCalls), /اتحفظت كلمة Ⲭⲁ/);
  assert.equal(buildState(kv).step, "more");
  // The stored word has the correct voice first: v2, then v1, v3.
  const record = kv.store.get(quizDataKey("m_learn_l1_04"));
  assert.equal(record.words.length, 1);
  assert.deepEqual(record.words[0].files, [
    quizAudioKey("m_learn_l1_04", record.words[0].wordId, 1),
    quizAudioKey("m_learn_l1_04", record.words[0].wordId, 0),
    quizAudioKey("m_learn_l1_04", record.words[0].wordId, 2),
  ]);
  // The audio itself is in the DO as base64.
  const storedAudio = kv.store.get(record.words[0].files[0]);
  assert.equal(typeof storedAudio, "string");
  assert.ok(base64ToBytes(storedAudio).length > 1000);

  // Word 2: Ⲙⲁ — correct is the FIRST one (الأولى).
  await say(kvEnv, ADMIN, ORAL_QUIZ_BUILD_MORE_BUTTON);
  assert.equal(buildState(kv).step, "word");
  await say(kvEnv, ADMIN, "Ⲙⲁ");
  await sendVoice(kvEnv, ADMIN, { file_id: "v4", duration: 4, file_size: 5000 }, downloads);
  await sendVoice(kvEnv, ADMIN, { file_id: "v5", duration: 4, file_size: 5000 }, downloads);
  await sendVoice(kvEnv, ADMIN, { file_id: "v6", duration: 4, file_size: 5000 }, downloads);
  await say(kvEnv, ADMIN, "الأولى");
  assert.equal(kv.store.get(quizDataKey("m_learn_l1_04")).words.length, 2);
  const doneCalls = await say(kvEnv, ADMIN, ORAL_QUIZ_BUILD_DONE_BUTTON);
  assert.match(sentTexts(doneCalls), /خلصت!/);
  assert.match(sentTexts(doneCalls), /2 كلمة/);
  assert.equal(buildState(kv), undefined);

  // Play the built quiz: /oralquiz resolves to the last opened lesson.
  const quizCalls = await say(kvEnv, ADMIN, "/oralquiz");
  assert.equal(voices(quizCalls).length, 3, "three captioned voices from the DO");
  assert.deepEqual(voiceCaptions(quizCalls), ["١", "٢", "٣"]);
  assert.equal(polls(quizCalls).length, 1);
  assert.match(polls(quizCalls)[0].question, /Ⲭⲁ/);
  let state = quizState(kv);
  assert.equal(state.lessonId, "m_learn_l1_04");
  // Word 1: correct vote + recording → 2/2.
  const vote1 = await vote(kvEnv, ADMIN, state.pollId, state.correctPos);
  assert.match(sentTexts(vote1), /✅ صح/);
  const word2Calls = await sendVoice(kvEnv, ADMIN, { file_id: "rec1", duration: 4, file_size: 5000 });
  assert.equal(voices(word2Calls).length, 3);
  assert.match(polls(word2Calls)[0].question, /Ⲙⲁ/);
  // Word 2: wrong vote + recording → 1/2 → final 3/4.
  state = quizState(kv);
  await vote(kvEnv, ADMIN, state.pollId, (state.correctPos + 1) % 3);
  const finalCalls = await sendVoice(kvEnv, ADMIN, { file_id: "rec2", duration: 4, file_size: 5000 });
  assert.match(sentTexts(finalCalls), /جبت 3 من 4 درجة/);
  assert.match(sentTexts(finalCalls), /Ⲭⲁ: 2\/2/);
  assert.match(sentTexts(finalCalls), /Ⲙⲁ: 1\/2/);
  assert.equal(quizState(kv), undefined);
  const result = kv.store.get(`oral:quiz:${ADMIN}`);
  assert.equal(result.lessons["m_learn_l1_04"].score, 3);
});

test("/addquiz is silent for students; /cancel drops the build and its audio", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  kv.store.set(`user:${STUDENT}`, { name: "Test Student", registeredAt: "2026-11-28T00:00:00.000Z", lastLessonId: "m_learn_l1_04" });
  const studentCalls = await say(kvEnv, STUDENT, "/addquiz");
  assert.equal(sentTexts(studentCalls), "");
  assert.equal(buildState(kv, STUDENT), undefined);

  // Admin: start, pick a lesson, send a word + one voice, then /cancel.
  seedAdmin(kv, { lastLessonId: "m_learn_l1_04" });
  const lesson = oralQuizLessonOptions()[1];
  const downloads = { v1: makeOpusFixture(1.2) };
  await say(kvEnv, ADMIN, "/addquiz");
  await say(kvEnv, ADMIN, lesson.label);
  await say(kvEnv, ADMIN, "Ⲭⲁ");
  await sendVoice(kvEnv, ADMIN, { file_id: "v1", duration: 4, file_size: 5000 }, downloads);
  const audioKey = buildState(kv).audioKeys[0];
  assert.ok(kv.store.get(audioKey));
  const cancelCalls = await say(kvEnv, ADMIN, "/cancel");
  assert.match(sentTexts(cancelCalls), /تم إلغاء إضافة اختبار الشفوي/);
  assert.equal(buildState(kv), undefined);
  assert.equal(kv.store.get(audioKey), undefined, "unfinished word audio is deleted");
  assert.equal(kv.store.get(quizDataKey("m_learn_l1_04")), undefined, "no lesson record is created");
});

test("a too-short builder voice is rejected and the step stays open", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv, { lastLessonId: "m_learn_l1_04" });
  const lesson = oralQuizLessonOptions()[1];
  const downloads = { v1: makeOpusFixture(1.2) };
  await say(kvEnv, ADMIN, "/addquiz");
  await say(kvEnv, ADMIN, lesson.label);
  await say(kvEnv, ADMIN, "Ⲭⲁ");
  const badCalls = await sendVoice(kvEnv, ADMIN, { file_id: "v1", duration: 1, file_size: 5000 }, downloads);
  assert.match(sentTexts(badCalls), /قصير جدًا/);
  assert.equal(buildState(kv).step, "voice1");
  const goodCalls = await sendVoice(kvEnv, ADMIN, { file_id: "v1", duration: 4, file_size: 5000 }, downloads);
  assert.match(sentTexts(goodCalls), /ابعت النطق التاني/);
  assert.equal(buildState(kv).step, "voice2");
});
