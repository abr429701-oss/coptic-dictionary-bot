import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { UserStore } from "../src/index.js";
import { FAQ_ANSWERS, normalizeFaqText, matchFaq } from "../src/faq.js";

// FAQ auto-answer (Telegram only, 4 Dec 2026, user order): a student's
// question gets a POINTER to the command/button that reaches it.
// Answers are the user's approved wording, applied as-is.

const A1 = FAQ_ANSWERS.getcode;
const A2 = FAQ_ANSWERS.learning;
const A3 = FAQ_ANSWERS.botinfo;
const A4 = FAQ_ANSWERS.download;
const A5 = FAQ_ANSWERS.certificate;
const A6 = FAQ_ANSWERS.keyboard;
const A7 = FAQ_ANSWERS.name;
const A8 = FAQ_ANSWERS.translatePhrase;

const answerOf = (text) => matchFaq(text)?.answer ?? null;
const idOf = (text) => matchFaq(text)?.id ?? null;

test("FAQ answers are the approved wording, applied as-is", () => {
  assert.equal(A1, "للحصول على الرقم الكودي اضغط على /getcode واتبع الخطوات");
  assert.equal(A2, "اضغط على /learnhere واختار المستوى الأول — 17 درس، والتاني 10 دروس");
  assert.equal(A3, "اضغط على /start وهتلاقي كل اللي البوت بيعمله");
  assert.equal(A4, "اضغط على /links وهتلاقي روابط التحميل لكل الأجهزة");
  assert.equal(A5, "من قائمة المستوى اضغط على زر الشهادة واكتب الرقم الكودي");
  assert.equal(A6, "اضغط على زر ⌨️ الكيبورد القبطي في القائمة");
  assert.equal(A7, "اضغط على /copticname واكتب الاسم");
  assert.equal(A8, "الخاصية دي غير متاحة");
});

test("normalization folds hamza/alef, ة/ى/ؤ/ئ and strips diacritics, tatweel, punctuation", () => {
  assert.equal(normalizeFaqText("إزَاي أخد الشهَادة؟"), "ازاي اخد الشهاده");
  assert.equal(normalizeFaqText("لوحة المفاتيح"), "لوحه المفاتيح");
  assert.equal(normalizeFaqText("مسطرة المسافات"), "مسطره المسافات");
  assert.equal(normalizeFaqText("المستوى الأول"), "المستوي الاول");
  assert.equal(normalizeFaqText("مُؤْمِن، رَئِيس!"), "مومن رييس");
  assert.equal(normalizeFaqText("GET CODE"), "get code");
  assert.equal(normalizeFaqText("  عايز   الرقم   الكودي  "), "عايز الرقم الكودي");
});

test("get-code: canonical, fuzzy and paraphrased asks all point to /getcode", () => {
  assert.equal(answerOf("عايز الرقم الكودي"), A1);
  assert.equal(answerOf("ازاي اجيب الرقم الكودي؟"), A1);
  assert.equal(answerOf("إزاى أجيب الرقم الكودى"), A1);
  assert.equal(answerOf("الرقم الكودي غلط"), A1);
  assert.equal(answerOf("الكود بتاعي ضاع"), A1);
  assert.equal(answerOf("عايز الكود"), A1);
  assert.equal(answerOf("how do I get code"), A1);
  assert.equal(answerOf("فين الرقم الكودي"), A1);
  assert.equal(answerOf("ينفع اطلع الرقم الكودي"), A1);
});

test("learning: wanting to learn or asking pronunciation rules points to /learnhere", () => {
  assert.equal(answerOf("عايز اتعلم قبطي"), A2);
  assert.equal(answerOf("ازاي اتعلم"), A2);
  assert.equal(answerOf("عايز اتعلم النطق"), A2);
  assert.equal(answerOf("ايه هي الدروس"), A2);
  assert.equal(answerOf("فين الدروس"), A2);
  assert.equal(answerOf("ايه المستويات"), A2);
  assert.equal(answerOf("قواعد النطق ايه"), A2);
  assert.equal(answerOf("قواعد نطق الحروف"), A2);
  assert.equal(answerOf("ازاي انطق حرف الالف"), A2);
  assert.equal(answerOf("عايز اتعلم القراءة"), A2);
  assert.equal(answerOf("عايز الدرس الاول"), A2);
  assert.equal(answerOf("عايز ادخل الدرس"), A2);
});

test("bot-info: bot-or-person, what it does and its name point to /start", () => {
  assert.equal(answerOf("ده بوت ولا شخص؟"), A3);
  assert.equal(answerOf("انت بوت ولا شخص"), A3);
  assert.equal(answerOf("انت ممكن تساعدني في ايه"), A3);
  assert.equal(answerOf("وظائف البوت؟"), A3);
  assert.equal(answerOf("أنت اسمك إيه"), A3);
  assert.equal(answerOf("البوت بيعمل ايه"), A3);
  assert.equal(answerOf("بتعمل ايه"), A3);
  assert.equal(answerOf("انت بوت"), A3);
  assert.equal(answerOf("ايه اللي تقدر تعمله"), A3);
});

test("download: asking for the app points to /links", () => {
  assert.equal(answerOf("عايز احمل البرنامج"), A4);
  assert.equal(answerOf("ازاي انزل التطبيق"), A4);
  assert.equal(answerOf("عايز تحميل التطبيق"), A4);
  assert.equal(answerOf("فين لينك التحميل"), A4);
  assert.equal(answerOf("ازاي احمل"), A4);
  assert.equal(answerOf("عايز اثبت التطبيق"), A4);
  assert.equal(answerOf("عايز انزل الابلكيشن"), A4);
});

test("certificate: asking for the certificate points to the level-menu button", () => {
  assert.equal(answerOf("ازاي اخد الشهاده"), A5);
  assert.equal(answerOf("عايز الشهاده"), A5);
  assert.equal(answerOf("عايز اطلع الشهاده"), A5);
  assert.equal(answerOf("الشهاده بتطلع امتي"), A5);
  assert.equal(answerOf("شهاده الكورس ازاي"), A5);
  assert.equal(answerOf("عايز شهاده المستوي الاول"), A5);
});

test("keyboard: asking for the Coptic keyboard points to its button", () => {
  assert.equal(answerOf("عايز الكيبورد القبطي"), A6);
  assert.equal(answerOf("فين الكيبورد"), A6);
  assert.equal(answerOf("عايز كيبورد قبطي"), A6);
  assert.equal(answerOf("لوحة المفاتيح فين"), A6);
  assert.equal(answerOf("مسطرة المسافات فين"), A6);
  assert.equal(answerOf("ازاي افتح الكيبورد"), A6);
});

test("name writing: اكتب + name + بالقبطي points to /copticname", () => {
  assert.equal(answerOf("اكتب اسمي بالقبطي"), A7);
  assert.equal(answerOf("عايز اكتب اسمي بالقبطي"), A7);
  assert.equal(answerOf("اكتب اسم امي بالقبطي"), A7);
  assert.equal(answerOf("ازاي اكتب اسمي بالحروف القبطيه"), A7);
  assert.equal(answerOf("اكتبلي اسمي بالقبطي"), A7);
});

test("translate a phrase (2+ content words) is not available", () => {
  assert.equal(answerOf("ترجم السلام عليكم"), A8);
  assert.equal(answerOf("ترجم صباح الخير"), A8);
  assert.equal(answerOf("ترجم hello world"), A8);
  assert.equal(answerOf("ترجم الجمله دي من العربي للقبطي"), A8);
  assert.equal(answerOf("ترجم من العربي للقبطي"), A8);
  assert.equal(answerOf("ترجم"), A8);
  assert.equal(answerOf("ترجمي الجمله دي"), A8);
  assert.equal(answerOf("عايز اترجم جمله طويله"), A8);
});

test("translate exactly one word falls through to the dictionary (no FAQ reply)", () => {
  assert.equal(matchFaq("ترجم سلام"), null);
  assert.equal(matchFaq("ترجم hello"), null);
  assert.equal(matchFaq("ترجم كلمه سلام"), null);
  assert.equal(matchFaq("ترجم السلام"), null);
});

test("translate-as-topic still goes to learning, not to the closed feature", () => {
  assert.equal(answerOf("عايز اتعلم الترجمه"), A2);
});

test("no-match: bare single words that could be dictionary lookups pass through", () => {
  for (const word of [
    "ⲁⲃⲏⲧ", "سلام", "تعلم", "اتعلم", "دروس", "كود", "شهاده",
    "كيبورد", "نطق", "بوت", "درس", "مستوي", "hello", "water",
  ]) {
    assert.equal(matchFaq(word), null, `bare word must not match: ${word}`);
  }
  // "ترجم" alone is the one exception: a request with 0 content words → A8.
  assert.equal(answerOf("ترجم"), A8);
});

test("no-match: commands and reply-keyboard button taps pass through unchanged", () => {
  for (const text of [
    "/start", "/getcode", "/learnhere", "/copticname", "/links", "/keyboard",
    "⌨️ الكيبورد القبطي", "📞 تواصل مع الإدارة", "🎲 كلمة عشوائية",
    "🔙 رجوع", "🏠 الرئيسية", "⏮ السابق", "التالي ⏭",
  ]) {
    assert.equal(matchFaq(text), null, `command/tap must not match: ${text}`);
  }
});

test("no-match: dictionary questions about a word stay dictionary lookups", () => {
  assert.equal(matchFaq("معني درس"), null);
  assert.equal(matchFaq("يعني ايه تعلم"), null);
  assert.equal(matchFaq("معني كيبورد"), null);
  assert.equal(matchFaq("ايه نطق كلمه ⲁⲃⲃⲁ"), null);
  assert.equal(matchFaq("معني شهاده"), null);
  assert.equal(matchFaq("يعني ايه بوت"), null);
  assert.equal(matchFaq("البوت مش شغال"), null);
});

test("excluded: the exam-gating question gets NO answer", () => {
  assert.equal(
    matchFaq("انا دخلت اول امتحان مش راضي ادخل الامتحان الثاني"),
    null,
  );
  assert.equal(matchFaq("فين الامتحان الالكتروني"), null);
  assert.equal(matchFaq("عايز ادخل الامتحان"), null);
});

test("no-match: empty and punctuation-only messages", () => {
  assert.equal(matchFaq(""), null);
  assert.equal(matchFaq("   "), null);
  assert.equal(matchFaq("؟؟؟"), null);
});

test("FAQ ids are stable per intent", () => {
  assert.equal(idOf("عايز الرقم الكودي"), "getcode");
  assert.equal(idOf("عايز اتعلم قبطي"), "learning");
  assert.equal(idOf("ده بوت ولا شخص؟"), "botinfo");
  assert.equal(idOf("عايز احمل البرنامج"), "download");
  assert.equal(idOf("ازاي اخد الشهاده"), "certificate");
  assert.equal(idOf("عايز الكيبورد"), "keyboard");
  assert.equal(idOf("اكتب اسمي بالقبطي"), "name");
  assert.equal(idOf("ترجم السلام عليكم"), "translatePhrase");
});

// ---------------------------------------------------------------------------
// Worker integration: the harness from test/worker.test.js — a real update
// posted to the worker, Telegram calls captured. Proves the wiring (name
// gate first, sessions first, FAQ before dictionary search), not just the
// matcher in isolation.
// ---------------------------------------------------------------------------
const token = "test-token";
const secret = "test-secret-should-be-long-enough";
const testRoot = fileURLToPath(new URL("..", import.meta.url));
const fakeAssets = {
  fetch: async (url) => {
    const pathname = new URL(url).pathname;
    if (!pathname.startsWith("/search-index/")) return new Response("Not found", { status: 404 });
    try {
      const bytes = readFileSync(resolve(testRoot, "public", pathname.slice(1)));
      return new Response(bytes, { headers: { "content-type": "application/json" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  },
};
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret, ASSETS: fakeAssets, VOICE_CAPTION: "off" };
const ADMIN = 813894692;

function fakeTelegramApi(calls) {
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    calls.push({ url: String(url), options, payload });
    return Response.json({ ok: true, result: { message_id: 900 } });
  };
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
  return { store, object, idFromName: (name) => name, get: () => ({ fetch: (url, options) => object.fetch(new Request(url, options)) }) };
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

const sendMessagesTo = (calls, chatId) =>
  calls.filter((c) => c.url.endsWith("/sendMessage") && c.payload?.chat_id === chatId);

test("worker: an FAQ question gets the pointer as plain text, no dictionary search", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9101;
  const response = await worker.fetch(updateRequest({
    message: { message_id: 1, text: "عايز الرقم الكودي", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  assert.equal(response.status, 200);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1, "the bot must reply to the user");
  assert.equal(toUser[0].payload.text, A1);
  assert.equal(toUser[0].payload.reply_markup, undefined, "FAQ replies are plain text, no buttons");
  assert.ok(
    !toUser.some((c) => String(c.payload.text ?? "").includes("<b>الكلمة:</b>")),
    "no dictionary card must be sent for an FAQ question",
  );
});

test("worker: a phrase-translation request gets «الخاصية دي غير متاحة»", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9102;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "ترجم السلام عليكم", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, A8);
});

test("worker: a plain dictionary word still searches (control)", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9103;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "ⲁⲃⲏⲧ", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.match(toUser[0].payload.text, /<b>الكلمة:<\/b> ⲁⲃⲏⲧ/u);
});

test("worker: the first-time name gate runs BEFORE the FAQ match", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9104;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "/start", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), kvEnv);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 2, text: "ازاي اخد الشهاده؟", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 2 },
  }), kvEnv);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, "الرجاء إدخال اسمك صحيحاً بالحروف فقط بدون رموز ولا أرقام.");
  assert.ok(!toUser.some((c) => c.payload.text === A5), "the FAQ answer must not fire while the name gate is open");
});

test("worker: an open /copticname session beats the FAQ match", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9105;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "/copticname", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), kvEnv);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 2, text: "عايز الرقم الكودي؟", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 2 },
  }), kvEnv);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  // The open session consumes the text as a name (it transliterates it) —
  // the point is the FAQ answer never fires inside the session.
  assert.match(toUser[0].payload.text, /^كتابة اسمك بالقبطية:/u);
  assert.ok(!toUser.some((c) => c.payload.text === A1), "the FAQ answer must not fire inside a /copticname session");
});

test("worker: /getcode, /learnhere, /copticname, /links and /start all exist", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  // /links and /start answer without a user store round trip; /getcode,
  // /learnhere and /copticname need the store — all must answer, none
  // may fall through to "اكتب الكلمة مباشرة للبحث".
  for (const [command, chatId] of [["/links", 9111], ["/start", 9112], ["/getcode", 9113], ["/learnhere", 9114], ["/copticname", 9115]]) {
    calls.length = 0;
    const response = await worker.fetch(updateRequest({
      message: { message_id: 1, text: command, chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
    }), kvEnv);
    assert.equal(response.status, 200, command);
    const toUser = sendMessagesTo(calls, chatId);
    assert.ok(toUser.length >= 1, `${command} must answer`);
    assert.notEqual(toUser[0].payload.text, "اكتب الكلمة مباشرة للبحث أو استخدم /start للبدء.", command);
  }
  void ADMIN;
});
