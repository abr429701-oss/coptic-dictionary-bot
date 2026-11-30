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
  ORAL_QUIZ_POLL_OPTIONS,
  quizTotalMarks,
  quizScore,
  buildQuizPollPayload,
  quizFinalText,
  getOralQuizResult,
  saveOralQuizResult,
  ORAL_QUIZ_NO_LESSON_TEXT,
  loadQuizLesson,
  quizLessonForSync,
  quizAudioKey,
  quizDataKey,
  bytesToBase64,
  quizResumeText,
} from "../src/oral-quiz.js";

const token = "test-token";
const secret = "test-secret-should-be-long-enough";
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret };
const ADMIN = 813894692;
const STUDENT = 111222333;

let hasFfmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { hasFfmpeg = false; }

function makeOpusFixture(freq, duration = 0.6) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "quiz-")), "one.ogg");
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

let pollSeq = 0; // module-level: every sendPoll in the file gets a fresh id
function fakeTelegramApi(calls) {
  globalThis.fetch = async (url, options = {}) => {
    const urlStr = String(url);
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
    if (urlStr.includes("script.google.com/macros")) {
      // The Shafawy Apps Script: a real write always carries a row.
      return Response.json({ ok: true, row: 2, updated: false });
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

function seedAdmin(kv, extra = {}) {
  kv.store.set(`user:${ADMIN}`, { name: "Admin Test", registeredAt: "2026-11-28T00:00:00.000Z", lastLessonId: "m_learn_l1_03", ...extra });
}

function seedStudent(kv, extra = {}) {
  kv.store.set(`user:${STUDENT}`, { name: "Test Student", registeredAt: "2026-11-28T00:00:00.000Z", lastLessonId: "m_learn_l1_03", ...extra });
}

// A new-shape DO quiz record: one voice per word + a correct slot.
function seedQuizRecord(kv, lessonId = ORAL_QUIZ_LESSON_ID, words = ["Ⲁⲧ", "Ⲧⲁ", "Ⲥⲁⲛ", "Ⲛⲁ"], correctSlots = [1, 0, 2, 1]) {
  const b64 = Buffer.from(makeOpusFixture(440)).toString("base64");
  const recordWords = words.map((word, i) => {
    const wordId = `w${i}`;
    kv.store.set(quizAudioKey(lessonId, wordId), b64);
    return { word, wordId, audio: quizAudioKey(lessonId, wordId), correctSlot: correctSlots[i] };
  });
  kv.store.set(quizDataKey(lessonId), { lessonId, lessonTitle: "الدرس الاول", words: recordWords });
  return recordWords;
}

function quizState(kv, userId = ADMIN) {
  return kv.store.get(`user:${userId}`)?.oralQuiz;
}

// --- pure helpers ----------------------------------------------------------

test("single-voice model: loadQuizLesson accepts the new shape only", async () => {
  const store = new Map();
  const call = async (payload) => {
    if (payload.op === "get") return { value: store.get(payload.key) ?? null };
    if (payload.op === "put") { store.set(payload.key, payload.value); return { ok: true }; }
    throw new Error(`unsupported op ${payload.op}`);
  };
  // Old 3-file shape: dropped entirely — the lesson has no quiz data.
  store.set(quizDataKey(ORAL_QUIZ_LESSON_ID), {
    lessonId: ORAL_QUIZ_LESSON_ID, lessonTitle: "الدرس الاول",
    words: [{ word: "Ⲁⲧ", wordId: "w0", files: ["a.ogg", "b.ogg", "c.ogg"], source: "r2" }],
  });
  assert.equal((await loadQuizLesson(call, ORAL_QUIZ_LESSON_ID)).words.length, 0);
  // New shape: one audio key + correctSlot.
  store.set(quizDataKey(ORAL_QUIZ_LESSON_ID), {
    lessonId: ORAL_QUIZ_LESSON_ID, lessonTitle: "الدرس الاول",
    words: [
      { word: "Ⲁⲧ", wordId: "w0", audio: "oral:quiz-audio:m_learn_l1_03:w0", correctSlot: 1 },
      { word: "Ⲧⲁ", wordId: "w1", audio: "oral:quiz-audio:m_learn_l1_03:w1", correctSlot: 3 },
    ],
  });
  const lesson = await loadQuizLesson(call, ORAL_QUIZ_LESSON_ID);
  assert.equal(lesson.words.length, 1, "correctSlot 3 is out of range and dropped");
  assert.equal(lesson.words[0].correctSlot, 1);
  assert.equal(quizTotalMarks(lesson.words), 2);
  assert.equal(quizScore([{ poll: 1, record: 1 }, { poll: 0, record: 1 }]), 3);
});

test("poll payload: quiz type, word in the question, fixed correct slot, no shuffling", () => {
  const payload = buildQuizPollPayload(123, "Ⲁⲧ", 1);
  assert.equal(payload.chat_id, 123);
  assert.match(payload.question, /Ⲁⲧ/);
  assert.equal(payload.type, "quiz");
  assert.equal(payload.correct_option_id, 1);
  assert.equal(payload.is_anonymous, false);
  assert.deepEqual(payload.options.map((o) => o.text), ["الأولى", "التانية", "التالتة"]);
  assert.match(payload.explanation, /رقم 2/);
});

test("final text totals the marks and lists every word", () => {
  const words = [{ word: "Ⲁⲧ" }, { word: "Ⲧⲁ" }, { word: "Ⲥⲁⲛ" }, { word: "Ⲛⲁ" }];
  const text = quizFinalText(7, 8, [{ poll: 1, record: 1 }, { poll: 0, record: 1 }, { poll: 1, record: 1 }, { poll: 1, record: 1 }], words, "الدرس الاول");
  assert.match(text, /جبت 7 من 8 درجة/);
  assert.match(text, /Ⲁⲧ: 2\/2/);
  assert.match(text, /Ⲧⲁ: 1\/2/);
  assert.match(text, /Ⲛⲁ: 2\/2/);
});

test("resume text names the next word number", () => {
  assert.match(quizResumeText("الدرس الاول", 2), /الكلمة رقم 3/);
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

test("quizLessonForSync inlines one base64 audio + correctSlot per word", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const sc = (payload) => kv.object.fetch(new Request("https://store.test/", { method: "POST", body: JSON.stringify(payload) })).then((r) => r.json());
  seedQuizRecord(kv);
  const lesson = await quizLessonForSync(sc, ORAL_QUIZ_LESSON_ID);
  assert.equal(lesson.words.length, 4);
  for (const w of lesson.words) {
    assert.equal(typeof w.audio, "string");
    assert.equal(Buffer.from(w.audio, "base64").subarray(0, 4).toString("ascii"), "OggS");
    assert.ok(w.correctSlot >= 0 && w.correctSlot <= 2);
  }
  assert.deepEqual(lesson.words.map((w) => w.correctSlot), [1, 0, 2, 1]);
  assert.equal(await quizLessonForSync(sc, "m_learn_l9_99"), null);
});

// --- end to end through the webhook ----------------------------------------

test("button → 1 voice + poll → correct vote → record → next word … → final score", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv);
  seedQuizRecord(kv);

  const startCalls = await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  assert.equal(voices(startCalls).length, 1, "one single voice per word");
  assert.equal(voices(startCalls)[0].payload.caption, undefined, "no caption — the numbers are spoken inside the voice");
  assert.equal(polls(startCalls).length, 1, "one quiz poll right after it");
  assert.match(polls(startCalls)[0].question, /Ⲁⲧ/);
  assert.equal(polls(startCalls)[0].correct_option_id, 1, "the recording's fixed correct slot, not shuffled");
  let state = quizState(kv);
  assert.equal(state.awaiting, "poll");
  assert.equal(state.wordIndex, 0);
  assert.equal(state.correctSlot, 1);

  // Word 1: correct vote (2/2 after a valid recording).
  const vote1 = await vote(kvEnv, ADMIN, state.pollId, state.correctSlot);
  assert.match(sentTexts(vote1), /✅ صح/);
  assert.match(sentTexts(vote1), /سجّلها هنا/);
  assert.equal(quizState(kv).awaiting, "record");
  assert.equal(quizState(kv).marks[0].poll, 1);
  const word2Calls = await sendVoice(kvEnv, ADMIN, { file_id: "rec1", duration: 4, file_size: 5000 });
  assert.equal(voices(word2Calls).length, 1);
  assert.match(polls(word2Calls)[0].question, /Ⲧⲁ/);
  state = quizState(kv);
  assert.equal(state.wordIndex, 1);

  // Word 2: wrong vote (1/2 after a valid recording).
  const wrongOption = (state.correctSlot + 1) % 3;
  const vote2 = await vote(kvEnv, ADMIN, state.pollId, wrongOption);
  assert.match(sentTexts(vote2), /❌ غلط/);
  assert.equal(quizState(kv).marks[1].poll, 0);
  await sendVoice(kvEnv, ADMIN, { file_id: "rec2", duration: 4, file_size: 5000 });

  // Word 3: correct vote + recording.
  state = quizState(kv);
  await vote(kvEnv, ADMIN, state.pollId, state.correctSlot);
  await sendVoice(kvEnv, ADMIN, { file_id: "rec3", duration: 4, file_size: 5000 });

  // Word 4: correct vote + recording → final score 7/8.
  state = quizState(kv);
  assert.equal(state.wordIndex, 3);
  await vote(kvEnv, ADMIN, state.pollId, state.correctSlot);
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

test("no DO record and no bundle: the quiz button answers that no quiz exists", async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv);
  // L1_03 has NO re-recorded data yet — the obsolete bundle must not serve.
  const calls = await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  assert.match(sentTexts(calls), new RegExp(ORAL_QUIZ_NO_LESSON_TEXT.slice(0, 12)));
  assert.equal(quizState(kv), undefined);
});

test("each solved word posts the RUNNING score to the Shafawy sheet immediately", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv, SHAFAWY_SHEET_URL: "https://script.google.com/macros/s/SHAFAWY/exec", SHAFAWY_SHEET_SECRET: "shafawy-test-secret" };
  // The admin's registry entry (by phone) is the identity source of
  // truth: its name + code must land in the Sheet, not the Telegram
  // display name.
  seedAdmin(kv, { getcodePhone: "201207829388" });
  kv.store.set("getcode:registry:201207829388", { name: "اختبار شفوي", code: "85967151", updatedAt: "2026-11-29T00:00:00.000Z" });
  seedQuizRecord(kv);

  await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  // 4 words: correct vote + valid recording each → 8/8. After every
  // solved word a Sheet POST carries the running score (2, 4, 6, then
  // the final 8) — never waiting for the quiz to end.
  for (let i = 0; i < 4; i++) {
    const state = quizState(kv);
    await vote(kvEnv, ADMIN, state.pollId, state.correctSlot);
    const calls = await sendVoice(kvEnv, ADMIN, { file_id: `rec${i}`, duration: 4, file_size: 5000 });
    const sheetCalls = calls.filter((c) => c.url === "https://script.google.com/macros/s/SHAFAWY/exec");
    assert.equal(sheetCalls.length, 1, `exactly one Sheet POST after word ${i + 1}`);
    const body = sheetCalls[0].payload;
    assert.equal(body.secret, "shafawy-test-secret");
    assert.equal(body.name, "اختبار شفوي", "registry name wins over the Telegram name");
    assert.equal(body.code, "85967151");
    assert.equal(body.lesson, "الدرس الاول");
    assert.equal(body.score, (i + 1) * 2, "running score, not just the final one");
    assert.equal(body.total, 8);
    assert.match(body.date, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    assert.equal(body.platform, "تلجرام");
    if (i === 3) assert.match(sentTexts(calls), /جبت 8 من 8 درجة/, "the result message still arrives");
    // The Sheet POST outcome is stored for diagnostics, per post.
    const lastPost = kv.store.get(`oral:shafawy-last-post:${ADMIN}`);
    assert.equal(lastPost.ok, true);
    assert.equal(lastPost.row, 2);
    assert.equal(lastPost.lesson, "الدرس الاول");
  }
  // Shared completion is written for the code, progress cleared.
  const done = kv.store.get("oral:shared-done:85967151:m_learn_l1_03");
  assert.equal(done.score, 8);
  assert.equal(done.total, 8);
  assert.equal(kv.store.get("oral:shared-progress:85967151:m_learn_l1_03"), undefined);
});

test("shared in-progress resumes after the last solved word (admin included)", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv, { getcodePhone: "201207829388" });
  kv.store.set("getcode:registry:201207829388", { name: "اختبار شفوي", code: "85967151", updatedAt: "2026-11-29T00:00:00.000Z" });
  seedQuizRecord(kv);
  // Two words solved on another bot: resume at word 3 (index 2).
  kv.store.set("oral:shared-progress:85967151:m_learn_l1_03", {
    lessonId: "m_learn_l1_03", wordIndex: 2,
    marks: [{ poll: 1, record: 1 }, { poll: 0, record: 1 }],
    score: 3, total: 8, updatedAt: "2026-11-29T06:00:00.000Z",
  });
  const startCalls = await say(kvEnv, ADMIN, "/oralquiz");
  assert.match(sentTexts(startCalls), /من الكلمة رقم 3/);
  assert.match(polls(startCalls)[0].question, /Ⲥⲁⲛ/);
  const state = quizState(kv);
  assert.equal(state.wordIndex, 2);
  assert.deepEqual(state.marks, [{ poll: 1, record: 1 }, { poll: 0, record: 1 }]);
  // Finish the last two words (both correct) → 3 + 2 + 2 = 7/8.
  await vote(kvEnv, ADMIN, state.pollId, state.correctSlot);
  await sendVoice(kvEnv, ADMIN, { file_id: "rec3", duration: 4, file_size: 5000 });
  const state2 = quizState(kv);
  await vote(kvEnv, ADMIN, state2.pollId, state2.correctSlot);
  const finalCalls = await sendVoice(kvEnv, ADMIN, { file_id: "rec4", duration: 4, file_size: 5000 });
  assert.match(sentTexts(finalCalls), /جبت 7 من 8 درجة/);
  assert.equal(kv.store.get("oral:shared-done:85967151:m_learn_l1_03").score, 7);
});

test("shared completed does NOT block the admin (exempt), but starts fresh", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv, { getcodePhone: "201207829388" });
  kv.store.set("getcode:registry:201207829388", { name: "اختبار شفوي", code: "85967151", updatedAt: "2026-11-29T00:00:00.000Z" });
  seedQuizRecord(kv);
  kv.store.set("oral:shared-done:85967151:m_learn_l1_03", { lessonId: "m_learn_l1_03", score: 8, total: 8, at: "2026-11-29T06:00:00.000Z" });
  const startCalls = await say(kvEnv, ADMIN, "/oralquiz");
  assert.equal(polls(startCalls).length, 1);
  assert.match(polls(startCalls)[0].question, /Ⲁⲧ/);
  assert.equal(quizState(kv).wordIndex, 0);
});

test("voice before the poll is answered gets a hint and the poll stays open", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv);
  seedQuizRecord(kv);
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
  seedQuizRecord(kv);
  await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  let state = quizState(kv);
  await vote(kvEnv, ADMIN, state.pollId, state.correctSlot);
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
  seedQuizRecord(kv);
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

test("an old correctPos-only state still votes against the word's correctSlot", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv);
  seedQuizRecord(kv);
  await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  const user = kv.store.get(`user:${ADMIN}`);
  const state = user.oralQuiz;
  kv.store.set(`user:${ADMIN}`, { ...user, oralQuiz: { ...state, correctSlot: undefined, correctPos: state.correctSlot } });
  const calls = await vote(kvEnv, ADMIN, state.pollId, state.correctSlot);
  assert.match(sentTexts(calls), /✅ صح/);
});

test("/oralquiz starts the quiz directly; /cancel clears it", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv, { lastLessonId: undefined });
  seedQuizRecord(kv);
  const startCalls = await say(kvEnv, ADMIN, "/oralquiz");
  assert.equal(voices(startCalls).length, 1);
  assert.equal(polls(startCalls).length, 1);
  const cancelCalls = await say(kvEnv, ADMIN, "/cancel");
  assert.match(sentTexts(cancelCalls), /تم إلغاء اختبار الشفوي/);
  assert.equal(quizState(kv), undefined);
});

test("quiz button on the wrong lesson answers plainly", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedAdmin(kv, { lastLessonId: "m_learn_l1_04" });
  seedQuizRecord(kv);
  const calls = await say(kvEnv, ADMIN, ORAL_QUIZ_BUTTON);
  assert.match(sentTexts(calls), new RegExp(ORAL_QUIZ_NO_LESSON_TEXT.slice(0, 12)));
  assert.equal(quizState(kv), undefined);
});

// --- open to all students (30 Nov 2026): the trial is over -----------

test("student tapping the quiz button or typing /oralquiz starts the quiz", async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  seedStudent(kv);
  seedQuizRecord(kv);
  const startCalls = await say(kvEnv, STUDENT, ORAL_QUIZ_BUTTON);
  assert.equal(voices(startCalls).length, 1, "one single voice per word");
  assert.equal(polls(startCalls).length, 1, "one quiz poll right after it");
  assert.equal(quizState(kv, STUDENT)?.awaiting, "poll");
  // /oralquiz starts it too (a fresh student record).
  const kv2 = fakeKv();
  const kvEnv2 = { ...env, USERS: kv2 };
  seedStudent(kv2);
  seedQuizRecord(kv2);
  const cmdCalls = await say(kvEnv2, STUDENT, "/oralquiz");
  assert.equal(voices(cmdCalls).length, 1);
  assert.equal(polls(cmdCalls).length, 1);
  assert.equal(quizState(kv2, STUDENT)?.awaiting, "poll");
});

test("a student's voice in a record wait is consumed (not dropped)", { skip: !hasFfmpeg }, async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  kv.store.set(`user:${STUDENT}`, {
    name: "Test Student",
    registeredAt: "2026-11-28T00:00:00.000Z",
    lastLessonId: "m_learn_l1_03",
    oralQuiz: { lessonId: ORAL_QUIZ_LESSON_ID, attempt: 1, wordIndex: 0, correctSlot: 0, pollId: "poll-stale", pollMessageId: 1, awaiting: "record", marks: [{ poll: 1, record: 0 }] },
  });
  seedQuizRecord(kv);
  const calls = await sendVoice(kvEnv, STUDENT, { file_id: "rec-student", duration: 5, file_size: 5000 });
  assert.equal(quizState(kv, STUDENT)?.wordIndex, 1, "the recording advanced the student to word 2");
  assert.equal(voices(calls).length, 1, "the next word's voice went out");
});
