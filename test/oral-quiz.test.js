import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import worker, { UserStore } from "../src/index.js";
import {
  ORAL_QUIZ_BUTTON,
  ORAL_QUIZ_LESSON_ID,
  ORAL_QUIZ_SLOT_CAPTIONS,
  quizWords,
  quizWordUrl,
  fetchVariantAudio,
  quizTotalMarks,
  shuffleQuizOrder,
  buildQuizPollPayload,
  quizFinalText,
  getOralQuizResult,
  saveOralQuizResult,
  ORAL_QUIZ_NO_LESSON_TEXT,
} from "../src/oral-quiz.js";

const token = "test-token";
const secret = "test-secret-should-be-long-enough";
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret };
const ADMIN = 813894692;
const STUDENT = 111222333;

let hasFfmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { hasFfmpeg = false; }

// One tiny Opus fixture per variant file (distinct tone per file so a splice
// of the wrong files would still parse, but the mapping is by file name).
function makeOpusFixture(freq, duration = 0.6) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "quiz-")), "one.ogg");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${duration}`,
    "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", file]);
  const buffer = readFileSync(file);
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length);
}

let fixtures = null;
function variantFixtures() {
  if (fixtures) return fixtures;
  fixtures = {};
  const names = quizWords().flatMap((w) => w.files);
  names.forEach((name, i) => { fixtures[name] = makeOpusFixture(300 + i * 40); });
  return fixtures;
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

let pollSeq = 0; // module-level: every sendPoll in the file gets a fresh id
function fakeTelegramApi(calls) {
  globalThis.fetch = async (url, options = {}) => {
    const urlStr = String(url);
    // The quiz fetches its 3 variant files from R2 before splicing them.
    if (urlStr.includes("r2.dev/oral-quiz/l1-03/")) {
      const name = urlStr.split("/").pop();
      const buf = variantFixtures()[name];
      if (!buf) return new Response("Not found", { status: 404 });
      return new Response(buf, { headers: { "content-type": "audio/ogg" } });
    }
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    calls.push({ url: urlStr, options, payload });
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
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": secret,
      ...headers,
    },
    body: JSON.stringify(update),
  });
}

async function drive(envWithKv, update) {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest(update), envWithKv);
  return calls;
}

async function say(envWithKv, userId, text) {
  return drive(envWithKv, { message: { text, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Test" } } });
}

async function sendVoice(envWithKv, userId, voice) {
  return drive(envWithKv, { message: { voice, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Test" } } });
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

function seedStudent(kv, extra = {}) {
  kv.store.set(`user:${STUDENT}`, { name: "Test Student", registeredAt: "2026-11-28T00:00:00.000Z", lastLessonId: "m_learn_l1_03", ...extra });
}

function quizState(kv, userId = ADMIN) {
  return kv.store.get(`user:${userId}`)?.oralQuiz;
}

// --- pure helpers ----------------------------------------------------------

test("quiz data: 4 words of L1_03, 3 variants each, 8 marks total", () => {
  assert.equal(quizWords().length, 4);
  assert.deepEqual(quizWords().map((w) => w.word), ["Ⲁⲧ", "Ⲧⲁ", "Ⲥⲁⲛ", "Ⲛⲁ"]);
  for (const word of quizWords()) assert.equal(word.files.length, 3);
  assert.equal(quizTotalMarks(), 8);
});

test("shuffleQuizOrder is a permutation and correctPos points at variant 0", () => {
  for (let i = 0; i < 50; i += 1) {
    const { order, correctPos } = shuffleQuizOrder();
    assert.deepEqual([...order].sort(), [0, 1, 2]);
    assert.equal(order[correctPos], 0);
  }
  // Deterministic with an injected random source.
  const { order } = shuffleQuizOrder(() => 0);
  assert.deepEqual(order, [1, 2, 0]);
});

test("poll payload: quiz type, word in the question, 3 text options, non-anonymous", () => {
  const payload = buildQuizPollPayload(123, "Ⲁⲧ", 2);
  assert.equal(payload.chat_id, 123);
  assert.match(payload.question, /Ⲁⲧ/);
  assert.equal(payload.type, "quiz");
  assert.equal(payload.correct_option_id, 2);
  assert.equal(payload.is_anonymous, false);
  assert.deepEqual(payload.options.map((o) => o.text), ["الأولى", "التانية", "التالتة"]);
  assert.match(payload.explanation, /رقم 3/);
});

test("final text totals the marks and lists every word", () => {
  const text = quizFinalText(7, 8, [{ poll: 1, record: 1 }, { poll: 0, record: 1 }, { poll: 1, record: 1 }, { poll: 1, record: 1 }]);
  assert.match(text, /جبت 7 من 8 درجة/);
  assert.match(text, /Ⲁⲧ: 2\/2/);
  assert.match(text, /Ⲧⲁ: 1\/2/);
  assert.match(text, /Ⲛⲁ: 2\/2/);
});

test("result storage: a retake overwrites the score and bumps attempts", async () => {
  const store = new Map();
  const call = async (payload) => {
    if (payload.op === "get") return { value: store.get(payload.key) ?? null };
    if (payload.op === "put") { store.set(payload.key, payload.value); return { ok: true }; }
    throw new Error(`unsupported op ${payload.op}`);
  };
  await saveOralQuizResult(call, ADMIN, "Admin Test", ORAL_QUIZ_LESSON_ID, 8, 8, []);
  await saveOralQuizResult(call, ADMIN, "Admin Test", ORAL_QUIZ_LESSON_ID, 5, 8, []);
  const record = await getOralQuizResult(call, ADMIN);
  assert.equal(record.lessons[ORAL_QUIZ_LESSON_ID].score, 5);
  assert.equal(record.lessons[ORAL_QUIZ_LESSON_ID].attempts, 2);
  assert.equal(await getOralQuizResult(call, 999), null);
});

test("fetchVariantAudio returns bytes on 200 and null on failure", { skip: !hasFfmpeg }, async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const buf = await fetchVariantAudio(fetch, quizWordUrl(quizWords()[0].files[0]));
  assert.ok(buf?.byteLength > 0);
  globalThis.fetch = async () => new Response("Not found", { status: 404 });
  assert.equal(await fetchVariantAudio(fetch, quizWordUrl(quizWords()[0].files[0])), null);
});

// --- end to end through the webhook ----------------------------------------

test("button → 3 captioned voices + poll → correct vote → record → next word … → final score", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv);

  const startCalls = await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  assert.equal(voices(startCalls).length, 3, "three separate voice messages");
  assert.deepEqual(voiceCaptions(startCalls), ["١", "٢", "٣"], "each voice captioned with its number");
  assert.equal(polls(startCalls).length, 1, "one quiz poll right after them");
  assert.match(polls(startCalls)[0].question, /Ⲁⲧ/);
  let state = quizState(kv);
  assert.equal(state.awaiting, "poll");
  assert.equal(state.wordIndex, 0);
  assert.deepEqual([...state.order].sort(), [0, 1, 2]);
  assert.equal(state.order[state.correctPos], 0);

  // Word 1: correct vote (2/2 after a valid recording).
  const vote1 = await vote(kvEnv, ADMIN, state.pollId, state.correctPos);
  assert.match(sentTexts(vote1), /✅ صح/);
  assert.match(sentTexts(vote1), /سجّلها هنا/);
  assert.equal(quizState(kv).awaiting, "record");
  assert.equal(quizState(kv).marks[0].poll, 1);
  const word2Calls = await sendVoice(kvEnv, ADMIN, { file_id: "rec1", duration: 4, file_size: 5000 });
  assert.equal(voices(word2Calls).length, 3);
  assert.deepEqual(voiceCaptions(word2Calls), ["١", "٢", "٣"]);
  assert.match(polls(word2Calls)[0].question, /Ⲧⲁ/);
  state = quizState(kv);
  assert.equal(state.wordIndex, 1);

  // Word 2: wrong vote (1/2 after a valid recording).
  const wrongOption = (state.correctPos + 1) % 3;
  const vote2 = await vote(kvEnv, ADMIN, state.pollId, wrongOption);
  assert.match(sentTexts(vote2), /❌ غلط/);
  assert.equal(quizState(kv).marks[1].poll, 0);
  await sendVoice(kvEnv, ADMIN, { file_id: "rec2", duration: 4, file_size: 5000 });

  // Word 3: correct vote + recording.
  state = quizState(kv);
  await vote(kvEnv, ADMIN, state.pollId, state.correctPos);
  await sendVoice(kvEnv, ADMIN, { file_id: "rec3", duration: 4, file_size: 5000 });

  // Word 4: correct vote + recording → final score 7/8.
  state = quizState(kv);
  assert.equal(state.wordIndex, 3);
  await vote(kvEnv, ADMIN, state.pollId, state.correctPos);
  const finalCalls = await sendVoice(kvEnv, ADMIN, { file_id: "rec4", duration: 4, file_size: 5000 });
  const finalText = sentTexts(finalCalls);
  assert.match(finalText, /جبت 7 من 8 درجة/);
  assert.match(finalText, /Ⲁⲧ: 2\/2/);
  assert.match(finalText, /Ⲧⲁ: 1\/2/);
  assert.match(finalText, /Ⲥⲁⲛ: 2\/2/);
  assert.match(finalText, /Ⲛⲁ: 2\/2/);
  assert.equal(quizState(kv), undefined);
  const record = kv.store.get(`oral:quiz:${ADMIN}`);
  assert.equal(record.lessons[ORAL_QUIZ_LESSON_ID].score, 7);
  assert.equal(record.lessons[ORAL_QUIZ_LESSON_ID].attempts, 1);
  // The student's recordings are never stored: no file_id anywhere.
  assert.equal(JSON.stringify(record).includes("rec1"), false);
});

test("finishing a quiz posts the grade to the Shafawy sheet (fire-and-forget)", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv, SHAFAWY_SHEET_URL: "https://script.google.com/macros/s/SHAFAWY/exec", SHAFAWY_SHEET_SECRET: "shafawy-test-secret" };
  // The admin's registry entry (by phone) is the identity source of
  // truth: its name + code must land in the Sheet, not the Telegram
  // display name.
  seedAdmin(kv, { getcodePhone: "201207829388" });
  kv.store.set("getcode:registry:201207829388", { name: "اختبار شفوي", code: "85967151", updatedAt: "2026-11-29T00:00:00.000Z" });

  await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  // 4 words: correct vote + valid recording each → 8/8.
  for (let i = 0; i < 4; i++) {
    const state = quizState(kv);
    await vote(kvEnv, ADMIN, state.pollId, state.correctPos);
    const calls = await sendVoice(kvEnv, ADMIN, { file_id: `rec${i}`, duration: 4, file_size: 5000 });
    if (i !== 3) continue;
    const sheetCalls = calls.filter((c) => c.url === "https://script.google.com/macros/s/SHAFAWY/exec");
    assert.equal(sheetCalls.length, 1, "exactly one Sheet POST at finish");
    const body = sheetCalls[0].payload;
    assert.equal(body.secret, "shafawy-test-secret");
    assert.equal(body.name, "اختبار شفوي", "registry name wins over the Telegram name");
    assert.equal(body.code, "85967151");
    assert.equal(body.lesson, "الدرس الاول");
    assert.equal(body.score, 8);
    assert.equal(body.total, 8);
    assert.match(body.date, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.equal(body.platform, "تلجرام");
    assert.match(sentTexts(calls), /جبت 8 من 8 درجة/, "the result message still arrives");
  }
});

test("voice before the poll is answered gets a hint and the poll stays open", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv);
  await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  const calls = await sendVoice(kvEnv, ADMIN, { file_id: "early", duration: 4, file_size: 5000 });
  assert.match(sentTexts(calls), /جاوب على الاستبيان الأول/);
  assert.equal(quizState(kv).awaiting, "poll");
  assert.equal(quizState(kv).wordIndex, 0);
});

test("too-short recording is rejected and the wait stays open for a retry", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv);
  await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  let state = quizState(kv);
  await vote(kvEnv, ADMIN, state.pollId, state.correctPos);
  const shortCalls = await sendVoice(kvEnv, ADMIN, { file_id: "short", duration: 1, file_size: 3000 });
  assert.match(sentTexts(shortCalls), /قصير/);
  assert.equal(quizState(kv).awaiting, "record");
  const goodCalls = await sendVoice(kvEnv, ADMIN, { file_id: "good", duration: 4, file_size: 4000 });
  assert.equal(quizState(kv).wordIndex, 1);
  assert.match(polls(goodCalls)[0].question, /Ⲧⲁ/);
});

test("a vote for a stale poll (after restart) is ignored", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv);
  await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  const oldPollId = quizState(kv).pollId;
  const restartCalls = await say(kvEnv, ADMIN, "/oralquiz");
  assert.ok(restartCalls.some((c) => c.url.endsWith("/stopPoll")), "previous poll is stopped on restart");
  assert.notEqual(quizState(kv).pollId, oldPollId);
  assert.equal(quizState(kv).wordIndex, 0);
  const staleVote = await vote(kvEnv, ADMIN, oldPollId, 0);
  assert.equal(sent(staleVote).length, 0);
  assert.equal(quizState(kv).awaiting, "poll");
});

test("/oralquiz starts the quiz directly; /cancel clears it", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv, { lastLessonId: undefined });
  const startCalls = await say(kvEnv, ADMIN, "/oralquiz");
  assert.equal(voices(startCalls).length, 3);
  assert.deepEqual(voiceCaptions(startCalls), ["١", "٢", "٣"]);
  assert.equal(polls(startCalls).length, 1);
  const cancelCalls = await say(kvEnv, ADMIN, "/cancel");
  assert.match(sentTexts(cancelCalls), /تم إلغاء اختبار الشفوي/);
  assert.equal(quizState(kv), undefined);
});

test("quiz button on the wrong lesson answers plainly", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv, { lastLessonId: "m_learn_l1_04" });
  const calls = await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  assert.match(sentTexts(calls), new RegExp(ORAL_QUIZ_NO_LESSON_TEXT.slice(0, 12)));
  assert.equal(quizState(kv), undefined);
});

// --- admin-only trial: students must never see it --------------------------

test("student tapping the quiz button or typing /oralquiz gets no reply", async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedStudent(kv);
  assert.equal(sent(await say(kvEnv, STUDENT, ORAL_QUIZ_BUTTON)).length, 0);
  assert.equal(sent(await say(kvEnv, STUDENT, "/oralquiz")).length, 0);
  assert.equal(quizState(kv, STUDENT), undefined);
});

test("a stale quiz wait does not consume a student's voice", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  kv.store.set(`user:${STUDENT}`, {
    name: "Test Student",
    registeredAt: "2026-11-28T00:00:00.000Z",
    lastLessonId: "m_learn_l1_03",
    oralQuiz: { lessonId: ORAL_QUIZ_LESSON_ID, attempt: 1, wordIndex: 0, order: [0, 1, 2], correctPos: 0, pollId: "poll-stale", pollMessageId: 1, awaiting: "record", marks: [] },
  });
  await sendVoice(kvEnv, STUDENT, { file_id: "stale-voice", duration: 5, file_size: 5000 });
  assert.equal(quizState(kv, STUDENT), undefined);
  assert.equal(kv.store.get(`oral:quiz:${STUDENT}`), undefined);
});
