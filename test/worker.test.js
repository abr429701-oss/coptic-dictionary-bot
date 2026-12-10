
// Strip Arabic tashkeel and Coptic jinkim (combining marks) for test comparisons.
const stripDiacritics = (s) => String(s ?? "").replace(/[\u0300-\u036f\u064b-\u065f\u0670\u06d6-\u06ed]/gu, "");
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { UserStore, resetVoiceFileIdCache, resetCodeSheetCache, resetExamPatternCache } from "../src/index.js";
import { quickLookup } from "../src/features.js";
import { LEARN_LEVELS } from "../src/learn-manifest.js";
import { translateFieldValue, VALUE_TRANSLATIONS } from "../src/field-translations.js";
import { resetAudioCaches, NEURAL_VOICE_VERSION, audioVersion } from "../src/neural-voice.js";
import records from "../data/dictionary.json" with { type: "json" };

// The in-isolate audio memory must never leak one test's fetched word into the next test.
test.beforeEach(() => { resetAudioCaches(); resetVoiceFileIdCache(); });

// The Google Sheet is the source of truth for the dictionary, so a headword can gain a
// gender marker later (ⲁⲃⲱⲕ → ⲁⲃⲱⲕ (ⲡ)). Tests look a word up by its bare Coptic form so a
// sheet edit cannot break them.
const bareCoptic = (value) => stripDiacritics(value).replaceAll("`", "").replace(/\s*\([^)]*\)\s*/gu, " ").replace(/\s+/gu, " ").trim();
const findCopticRecord = (word) => records.find((record) => bareCoptic(record.coptic) === bareCoptic(word));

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
// Legacy two-message pipeline (result text, then voice). The atomic caption mode is
// covered by its own test at the end of this file.
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret, ASSETS: fakeAssets, VOICE_CAPTION: "off" };
const fakeOgg = () => new Response(new Uint8Array([79, 103, 103, 83, 1, 2, 3]), { headers: { "content-type": "audio/ogg" } });
const isGeneratedAudio = (url) => String(url).includes("raw.githubusercontent.com/abr429701-oss/coptic-dictionary-bot/audio/");
const firstMeaning = (value) => String(value ?? "").split(/[،,]/u)[0].trim();
const TEST_RECORD = records.find((record) => {
  const query = firstMeaning(record.english);
  if (!query || query.length < 3) return false;
  const englishMatches = records.filter((other) => firstMeaning(other.english) === query).length;
  const foreignMatch = records.some((other) => firstMeaning(other.translation_fr) === query || firstMeaning(other.translation_de) === query);
  return englishMatches === 1 && !foreignMatch;
}) ?? records.find((record) => record.english);
const TEST_QUERY = String(TEST_RECORD?.english ?? "see").split(/[،,]/u)[0].trim();
const TEST_COPTIC = String(TEST_RECORD?.coptic ?? "ⲁⲛⲁⲩ");
const JINKIM_RECORD = records.find((record) => String(record.coptic ?? "").includes("\u0300"));
const JINKIM_WORD = String(JINKIM_RECORD?.coptic ?? "ⲁⲧⲥ̀ϧⲁⲓ");
const JINKIM_PLAIN = JINKIM_WORD.replaceAll("\u0300", "");
const JINKIM_BACKTICK = JINKIM_WORD.replace("\u0300", "`");
const escapeRegex = (value) => String(value ?? "").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

function fakeTelegramApi(calls) {
  globalThis.fetch = async (url, options = {}) => {
    if (isGeneratedAudio(url)) return fakeOgg();
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    const isNotice = String(url).endsWith("/sendMessage") && String(payload?.chat_id) === "813894692" &&
      /^(🆕|✅ أكمل التسجيل)/u.test(payload?.text ?? "");
    if (isNotice) (calls.notices ??= []).push(payload);
    else calls.push({ url: String(url), options, payload });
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

test("health endpoint is public and returns ready", async () => {
  const response = await worker.fetch(new Request("https://bot.test/health"), env);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /ready/u);
});

test("lesson video proxy streams Drive video with clean media headers", async () => {
  const videoId = LEARN_LEVELS.flatMap((level) => level.lessons)
    .flatMap((lesson) => lesson.items)
    .find((item) => item.kind === "video").driveId;
  const realFetch = globalThis.fetch;
  const seen = {};
  globalThis.fetch = async (input, init) => {
    seen.url = String(input);
    seen.range = init?.headers?.range ?? null;
    return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), {
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "content-length": "10285132",
        "content-range": "bytes 0-7/10285132",
        "accept-ranges": "bytes",
        "content-disposition": "attachment; filename=\"x.mp4\"",
      },
    });
  };
  try {
    const response = await worker.fetch(
      new Request(`https://bot.test/video/${videoId}`, { headers: { range: "bytes=0-7" } }), env,
    );
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-type"), "video/mp4");
    assert.equal(response.headers.get("content-range"), "bytes 0-7/10285132");
    assert.equal(response.headers.get("accept-ranges"), "bytes");
    assert.equal(response.headers.get("content-disposition"), null);
    assert.equal(await response.text(), "\0\0\0\u0018ftyp");
    assert.ok(seen.url.includes("drive.google.com/uc?export=download"), "fetches from Drive");
    assert.equal(seen.range, "bytes=0-7", "forwards the Range header");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("lesson video proxy rejects ids outside the lesson manifest", async () => {
  const response = await worker.fetch(new Request("https://bot.test/video/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), env);
  assert.equal(response.status, 404);
});

test("lesson media proxy serves lesson photos with clean headers", async () => {
  const photoId = LEARN_LEVELS.flatMap((level) => level.lessons)
    .flatMap((lesson) => lesson.items)
    .find((item) => item.kind === "photo").driveId;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(new Uint8Array([255, 216, 255, 224]), {
    status: 200,
    headers: {
      "content-type": "image/jpeg",
      "content-length": "40450",
      "content-disposition": "attachment; filename=\"x.jpg\"",
    },
  });
  try {
    const response = await worker.fetch(new Request(`https://bot.test/media/${photoId}`), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    assert.equal(response.headers.get("content-disposition"), null);
    assert.equal((await response.arrayBuffer()).byteLength, 4);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("lesson media proxy rejects non-image/video upstreams", async () => {
  const videoId = LEARN_LEVELS.flatMap((level) => level.lessons)
    .flatMap((lesson) => lesson.items)
    .find((item) => item.kind === "video").driveId;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("<html>quota exceeded</html>", {
    status: 200, headers: { "content-type": "text/html" },
  });
  try {
    const response = await worker.fetch(new Request(`https://bot.test/media/${videoId}`), env);
    assert.equal(response.status, 502);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// A small «تجميع الرقم الكودي» sheet: header row, two real codes, one junk row.
const CODE_SHEET_CSV = [
  '"الرقم الكودي","الاسم ثلاثي","رقم الموبايل"',
  '"54917515","هيلانة ادورد حنا","1202208368"',
  '"3442935","هيلانة ادورد حنا","1202208368"',
  '"1","2"',
].join("\n");

test("checkcode returns the name for a code in the live registration sheet", async () => {
  resetCodeSheetCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(CODE_SHEET_CSV, { status: 200, headers: { "content-type": "text/csv" } });
  try {
    const response = await worker.fetch(new Request("https://bot.test/checkcode?code=54917515"), env);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.name, "هيلانة ادورد حنا");
    const missing = await worker.fetch(new Request("https://bot.test/checkcode?code=99999999"), env);
    assert.equal((await missing.json()).ok, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("checkcode rejects a malformed code without reading the sheet", async () => {
  const response = await worker.fetch(new Request("https://bot.test/checkcode?code=abc"), env);
  assert.equal(response.status, 400);
});

test("checkcode reads the sheet once and caches it", async () => {
  resetCodeSheetCache();
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { calls++; return new Response(CODE_SHEET_CSV, { status: 200 }); };
  try {
    await worker.fetch(new Request("https://bot.test/checkcode?code=54917515"), env);
    await worker.fetch(new Request("https://bot.test/checkcode?code=3442935"), env);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("cert rejects a malformed code or level without reading the sheets", async () => {
  const badCode = await worker.fetch(new Request("https://bot.test/cert?code=abc&level=1"), env);
  assert.equal(badCode.status, 400);
  const badLevel = await worker.fetch(new Request("https://bot.test/cert?code=54917515&level=3"), env);
  assert.equal(badLevel.status, 400);
});

test("cert returns not-found JSON for a code nowhere in the sheets", async () => {
  const realFetch = globalThis.fetch;
  const settingsCsv = [
    '"h1","h2","h3","h4","h5","h6","h7"',
    '"Sheet1","y","CX","G","CY","CZ","AE,W,J,AA,Da,DB,DC"',
    '"LEVEL2","C","F","E","H","G","cd,ca,cb,cf,ce,bz"',
  ].join("\n");
  globalThis.fetch = async (url) => {
    if (String(url).includes("gid=36067296")) return new Response(settingsCsv, { status: 200 });
    return new Response('"x"\n', { status: 200 });
  };
  try {
    const response = await worker.fetch(new Request("https://bot.test/cert?code=99999999&level=1"), env);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, false);
    assert.equal(data.kind, "not-found");
  } finally {
    globalThis.fetch = realFetch;
  }
});

// A minimal viewform page: one code question with a regex validation.
const EXAM_PATTERN_PAGE = (() => {
  const codeQ = [1, "الرقم الكودي", "", 0, [[123, null, 1, null, [[4, 301, ["(54917515|6043415)"], "الرقم الكودي غير صحيح"]]]], null, null, null, null, null, null, [null, ""]];
  return `<html><head><script>FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify([null, ["label", [codeQ], [], null, null, null, null, [0, ""], "title"]])};</script></head></html>`;
})();

test("exam-pattern returns the live code pattern for a lesson exam form", async () => {
  resetExamPatternCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(EXAM_PATTERN_PAGE, { status: 200 });
  try {
    const response = await worker.fetch(new Request("https://bot.test/exam-pattern?formId=1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg"), env);
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.ok, true);
    assert.equal(data.pattern, "(54917515|6043415)");
    assert.equal(data.errorText, "الرقم الكودي غير صحيح");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("exam-pattern rejects a form id outside the lesson exams", async () => {
  const response = await worker.fetch(new Request("https://bot.test/exam-pattern?formId=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), env);
  assert.equal(response.status, 400);
});

test("exam-pattern reads the form once and caches it", async () => {
  resetExamPatternCache();
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { calls++; return new Response(EXAM_PATTERN_PAGE, { status: 200 }); };
  try {
    await worker.fetch(new Request("https://bot.test/exam-pattern?formId=1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg"), env);
    await worker.fetch(new Request("https://bot.test/exam-pattern?formId=1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg"), env);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("exam-pattern returns 502 when the form cannot be read", async () => {
  resetExamPatternCache();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("nope", { status: 500 });
  try {
    const response = await worker.fetch(new Request("https://bot.test/exam-pattern?formId=1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg"), env);
    assert.equal(response.status, 502);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("scheduled keep-warm tick runs without storage or Telegram work", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now() }, env);
  assert.equal(calls.length, 0, "the keep-warm tick must not send anything");
});

test("rejects webhook calls with an invalid secret", async () => {
  const response = await worker.fetch(updateRequest({ message: { text: "/start", chat: { id: 7 } } }, {
    "x-telegram-bot-api-secret-token": "wrong",
  }), env);
  assert.equal(response.status, 403);
});

test("/stats is not exposed to ordinary users", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const response = await worker.fetch(updateRequest({ message: { text: "/stats", chat: { id: 7 } } }), env);
  assert.equal(response.status, 200);
  // Only the reply to the user counts here: the first message in a fresh
  // isolate also fires the weekly-digest tick, whose admin notification is
  // sent from a fire-and-forget background task and may land in `calls` too.
  const toUser = calls.filter((c) => c.payload?.chat_id === 7);
  assert.equal(toUser.length, 1);
  assert.doesNotMatch(toUser[0].payload.text, /عدد سجلات القاموس|إحصائيات القاموس/u);
});

test("admin dashboard shows statistics and management buttons", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "/admin", chat: { id: ADMIN }, from: { id: ADMIN } } }), kvEnv);
  const dashboard = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload;
  assert.ok(dashboard);
  assert.match(dashboard.text, /لوحة تحكم الأدمن/u);
  assert.match(dashboard.text, /كلمات القاموس/u);
  assert.match(JSON.stringify(dashboard.reply_markup), /مزامنة الأصوات/u);
  assert.match(JSON.stringify(dashboard.reply_markup), /مزامنة المستخدمين/u);
});

test("an exact word is shown directly, without a suggestions list", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const response = await worker.fetch(updateRequest({ message: { text: "ⲁⲃⲏⲧ", chat: { id: 8 } } }), env);
  assert.equal(response.status, 200);
  const message = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload;
  assert.ok(message);
  assert.notEqual(message.text, "اختر من الاقتراحات التالية:");
  assert.match(stripDiacritics(message.text), /<b>الكلمة:<\/b> ⲁⲃⲏⲧ/u);
  assert.match(message.text, /<b>المعنى:<\/b> [^\n،]+\n/u);
});

test("a word that is not exact shows unique words starting with it as word-only buttons", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "ⲁⲃ", chat: { id: 18 } } }), env);
  const message = calls.find((call) => call.url.endsWith("/sendMessage")).payload;
  assert.equal(message.text, "اختر من الاقتراحات التالية:");
  const wordRows = message.reply_markup.inline_keyboard.filter((row) => row[0].callback_data.startsWith("w|"));
  const labels = wordRows.map((row) => row[0].text);
  assert.ok(labels.length > 1);
  assert.equal(new Set(labels).size, labels.length, "a suggestion is repeated");
  // Coptic proper nouns are written with capital letters in the sheet (Ⲁⲃⲃⲁⲕⲟⲩⲙ), so compare case-insensitively.
  assert.ok(labels.every((label) => bareCoptic(label).toLowerCase().startsWith("ⲁⲃ")));
});

// Search punctuation: a word typed with a mark attached ("سلام؟", "سلام!",
// "سلام.", "سلام،") must find the same record as the bare word, with the
// reply unchanged; a bare mark must find nothing and never crash.
async function searchText(query, chatId) {
  const calls = [];
  fakeTelegramApi(calls);
  const response = await worker.fetch(updateRequest({ message: { text: query, chat: { id: chatId } } }), env);
  assert.equal(response.status, 200);
  return calls.find((call) => call.url.endsWith("/sendMessage"))?.payload?.text ?? "";
}

test("a word typed with trailing punctuation finds the same word as the bare word", async () => {
  const bare = await searchText("سلام", 9101);
  assert.match(bare, /<b>الكلمة:<\/b> سلام/u);
  for (const [index, marked] of ["سلام؟", "سلام!", "سلام.", "سلام،", "سَلَام"].entries()) {
    assert.equal(await searchText(marked, 9102 + index), bare, `${marked} must return the bare-word reply unchanged`);
  }
});

test("a Coptic word typed with a trailing question mark finds the same word", async () => {
  const bare = await searchText("ⲁⲅⲁⲡⲏ", 9110);
  const marked = await searchText("ⲁⲅⲁⲡⲏ؟", 9111);
  assert.match(bare, /<b>الكلمة:<\/b> ⲁⲅⲁⲡⲏ \(ⲧ\)/u);
  assert.equal(marked, bare, "ⲁⲅⲁⲡⲏ؟ must return the bare-word reply unchanged");
});

test("a bare punctuation mark finds nothing and does not crash", async () => {
  for (const [index, mark] of ["؟", "!"].entries()) {
    const text = await searchText(mark, 9120 + index);
    assert.ok(text.startsWith("لا توجد نتائج حالياً لهذه الكلمة."), `${mark} must show the no-result text`);
  }
});

test("quickLookup finds a word typed with trailing punctuation", () => {
  const bare = quickLookup("سلام");
  assert.ok(bare);
  assert.equal(bare.coptic, "ⲁⲥⲡⲁⲥⲙⲟⲥ (ⲡ)");
  for (const marked of ["سلام؟", "سلام!", "سلام."]) assert.equal(quickLookup(marked)?.id, bare.id, `${marked} must find the same record`);
  assert.equal(quickLookup("ⲁⲅⲁⲡⲏ؟")?.coptic, "ⲁⲅⲁⲡⲏ (ⲧ)");
  assert.equal(quickLookup("؟"), null);
  assert.equal(quickLookup("!"), null);
});

test("tapping a suggested word shows that word", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "ⲁⲃ", chat: { id: 19 } } }), env);
  const first = calls.find((call) => call.url.endsWith("/sendMessage")).payload.reply_markup.inline_keyboard[0][0];
  calls.length = 0;
  await worker.fetch(updateRequest({ callback_query: { id: "w1", data: first.callback_data, message: { message_id: 1, chat: { id: 19 }, text: "x" } } }), env);
  const text = calls.find((call) => call.url.endsWith("/sendMessage")).payload.text;
  assert.ok(text.startsWith("<b>الكلمة:</b> "));
  assert.ok(text.replaceAll("`", "").includes(first.text.replace(/\u2007/gu, "").replaceAll("`", "")));
});

test("callback pagination edits the suggestions message using the query in the callback data", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const response = await worker.fetch(updateRequest({
    callback_query: {
      id: "callback-1",
      data: "p|1|ⲁ",
      message: { message_id: 34, chat: { id: 9 }, text: "اختر من الاقتراحات التالية:" },
    },
  }), env);
  assert.equal(response.status, 200);
  assert.ok(calls.some((call) => call.url.endsWith("/answerCallbackQuery")));
  const edit = calls.find((call) => call.url.endsWith("/editMessageText"))?.payload;
  assert.ok(edit);
  assert.equal(edit.chat_id, 9);
  assert.equal(edit.message_id, 34);
  assert.equal(edit.text, "اختر من الاقتراحات التالية:");
  assert.ok(edit.reply_markup.inline_keyboard.length > 0);
});

test("admin records a real Telegram voice file word by word and search reuses it", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "/record", chat: { id: ADMIN }, from: { id: ADMIN } } }), kvEnv);
  const prompt = calls.find((call) => call.url.endsWith("/sendMessage")).payload.text;
  assert.match(prompt, /تسجيل نطق كلمة جديدة/u);
  const id = kvEnv.USERS.store.get(`user:${ADMIN}`).voiceRec.id;
  assert.ok(Number.isInteger(id));
  calls.length = 0;
  await worker.fetch(updateRequest({ message: { voice: { file_id: "telegram-voice-1", duration: 2 }, chat: { id: ADMIN }, from: { id: ADMIN } } }), kvEnv);
  assert.equal(kvEnv.USERS.store.get(`voiceid:${id}`).fileId, "telegram-voice-1");
  assert.match(calls.find((call) => call.url.endsWith("/sendMessage")).payload.text, /تم حفظ تسجيل/u);
});

test("recorded voice is sent as the original Telegram file instead of TTS", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const record = TEST_RECORD;
  assert.ok(record && Number.isInteger(record.id));
  kvEnv.USERS.store.set(`voiceid:${record.id}`, { fileId: "original-file-id" });
  // Existing user: the word voice is what this test measures — a brand-new
  // user would get the welcome how-to voice first (test/welcome-voice.test.js).
  kvEnv.USERS.store.set("user:11", { name: "user 11" });
  await worker.fetch(updateRequest({ message: { text: TEST_QUERY, chat: { id: 11 }, from: { id: 11 } } }), kvEnv);
  const voice = calls.find((call) => call.url.endsWith("/sendVoice"));
  assert.ok(voice);
  assert.equal(voice.payload.voice, "original-file-id");
  assert.ok(!calls.some((call) => call.url.includes("translate_tts")));
});

test("search sends a pronunciation voice message after the result", async () => {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (isGeneratedAudio(url)) return fakeOgg();
    if (String(url).includes("translate_tts")) {
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } });
    }
    return Response.json({ ok: true, result: true });
  };
  const response = await worker.fetch(updateRequest({ message: { text: TEST_QUERY, chat: { id: 11 } } }), env);
  assert.equal(response.status, 200);
  assert.ok(calls.some((call) => call.url.endsWith("/sendMessage")));
  const voice = calls.find((call) => call.url.endsWith("/sendVoice"));
  assert.ok(voice);
  assert.equal(voice.options.body.get("chat_id"), "11");
});

test("a failing TTS service does not break the text result", async () => {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (isGeneratedAudio(url)) return new Response("missing", { status: 404 });
    if (String(url).includes("translate_tts")) return new Response("blocked", { status: 403 });
    return Response.json({ ok: true, result: true });
  };
  const response = await worker.fetch(updateRequest({ message: { text: TEST_COPTIC, chat: { id: 12 } } }), env);
  assert.equal(response.status, 200);
  assert.ok(calls.some((call) => call.url.endsWith("/sendMessage")));
  assert.ok(!calls.some((call) => call.url.endsWith("/sendVoice")));
});

test("a single result shows only word, meaning, kind and origin with no heading", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: TEST_QUERY, chat: { id: 13 } } }), env);
  const text = calls.find((call) => call.url.endsWith("/sendMessage")).payload.text;
  assert.ok(text.startsWith("<b>Word:</b> "));
  assert.match(text, /<b>Meaning:<\/b> /u);
  assert.doesNotMatch(text, /القاموس القبطي|نتائج|الصفحة|اليونانية|النطق|التهجئة|الجنس|الإنجليزية|كلمات مرتبطة/u);
  assert.doesNotMatch(text, /No more meanings|No more meanings are available/u);
  assert.ok(calls.find((call) => call.url.endsWith("/sendMessage"))?.payload.reply_markup?.inline_keyboard?.[0]?.[0]?.text.trim() === "");
});

test("tapping a suggestion from an Arabic search shows only the searched meaning", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "كوبري", chat: { id: 14 } } }), env);
  const first = calls.find((call) => call.url.endsWith("/sendMessage")).payload;
  const single = first.text.startsWith("<b>");
  const text = single ? first.text : await (async () => {
    const data = first.reply_markup.inline_keyboard[0][0].callback_data;
    calls.length = 0;
    await worker.fetch(updateRequest({ callback_query: { id: "c", data, message: { message_id: 1, chat: { id: 14 }, text: "x" } } }), env);
    return calls.find((call) => call.url.endsWith("/sendMessage")).payload.text;
  })();
  assert.match(stripDiacritics(text), /<b>الكلمة:<\/b> كوبري\n/u);
  assert.match(text, /<b>المعنى:<\/b> ⲁⲃⲁⲑⲣⲁ( \(ⲧ\))?\n/u);
  assert.doesNotMatch(text, /كلمات مرتبطة/u);
});

test("one or two letters show 10 tappable suggestions per page", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "ⲁⲃ", chat: { id: 15 } } }), env);
  const message = calls.find((call) => call.url.endsWith("/sendMessage")).payload;
  assert.equal(message.text, "اختر من الاقتراحات التالية:");
  const rows = message.reply_markup.inline_keyboard;
  const wordRows = rows.filter((row) => row[0].callback_data.startsWith("w|"));
  assert.equal(wordRows.length, 10);
  assert.ok(rows.at(-1).some((button) => button.callback_data.startsWith("p|1|")));
  assert.ok(!calls.some((call) => call.url.endsWith("/sendVoice")));
});

test("a one-letter exact word still shows suggestions instead of opening directly", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "ⲁ", chat: { id: 150 } } }), env);
  const message = calls.find((call) => call.url.endsWith("/sendMessage")).payload;
  assert.equal(message.text, "اختر من الاقتراحات التالية:");
  assert.ok(message.reply_markup.inline_keyboard.some((row) => row[0].callback_data.startsWith("w|")));
  assert.ok(!calls.some((call) => call.url.endsWith("/sendVoice")));
});

test("Arabic suggestions use Arabic labels instead of Coptic headwords", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "كو", chat: { id: 151 } } }), env);
  const message = calls.find((call) => call.url.endsWith("/sendMessage")).payload;
  assert.equal(message.text, "اختر من الاقتراحات التالية:");
  const labels = message.reply_markup.inline_keyboard
    .filter((row) => row[0].callback_data.startsWith("w|"))
    .map((row) => row[0].text);
  assert.ok(labels.length > 0);
  assert.ok(labels.every((label) => stripDiacritics(label).startsWith("كو")));
  assert.ok(labels.some((label) => /ك/u.test(label)));
  assert.ok(labels.every((label) => !/[\u2c80-\u2cff\u03e2-\u03ef]/u.test(label)));
});

test("tapping a suggestion sends the entry without a heading", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({
    callback_query: { id: "c2", data: "s|3", message: { message_id: 5, chat: { id: 16 }, text: "x" } },
  }), env);
  const message = calls.find((call) => call.url.endsWith("/sendMessage")).payload;
  assert.equal(message.chat_id, 16);
  assert.ok(message.text.startsWith("<b>الكلمة:</b> "));
});

test("multiple meanings are shown separately with a button for the next meaning", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const index = records.findIndex((item) => item.coptic === "ⲟⲩⲁⲓ");
  assert.ok(index >= 0);
  const firstCalls = [];
  fakeTelegramApi(firstCalls);
  await worker.fetch(updateRequest({ callback_query: {
    id: "meaning-1", data: `s|${index}|0`, message: { chat: { id: 74 }, message_id: 1, date: 1728000000 },
  } }), kvEnv);
  const first = firstCalls.find((call) => call.url.endsWith("/sendMessage")).payload;
  assert.match(first.text, /المعنى/u);
  assert.doesNotMatch(first.text, /هناك معنى آخر للكلمة التي بحثت بها/u);
  const next = first.reply_markup.inline_keyboard[0][0];
  assert.equal(next.text, "اعرض المزيد من الكلمات");

  const secondCalls = [];
  fakeTelegramApi(secondCalls);
  await worker.fetch(updateRequest({ callback_query: {
    id: "meaning-2", data: next.callback_data, message: { chat: { id: 74 }, message_id: 2, date: 1728000000 },
  } }), kvEnv);
  const second = secondCalls.find((call) => call.url.endsWith("/sendMessage")).payload;
  assert.match(second.text, /المعنى/u);
  assert.doesNotMatch(second.text, /،/u);
  assert.ok(secondCalls.some((call) => call.url.endsWith("/sendVoice")), "each chain result sends its word voice (consistent with the first result)");
});

test("the next-meaning button shows every meaning exactly once and then stops", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const meaningLine = (text) => /<b>المعنى:<\/b> ([^\n]*)/u.exec(text)?.[1];
  const candidates = [];
  records.forEach((record, index) => {
    if (candidates.length < 40 && String(record.meaning ?? "").split(/[،,؛;\n]/u).filter((part) => part.trim()).length >= 2) candidates.push(index);
  });
  assert.ok(candidates.length > 5);
  let longest = 0;
  for (const index of candidates) {
    const shown = [];
    let finalText = "";
    let data = `s|${index}|0`;
    for (let tap = 0; tap < 40 && data; tap += 1) {
      const calls = [];
      fakeTelegramApi(calls);
      await worker.fetch(updateRequest({ callback_query: {
        id: `walk-${index}-${tap}`, data, message: { chat: { id: 90 }, message_id: tap + 1, date: 1728000000 },
      } }), kvEnv);
      const sent = calls.find((call) => call.url.endsWith("/sendMessage")).payload;
      finalText = sent.text;
      shown.push(meaningLine(sent.text));
    data = sent.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
    if (data === "e" || data === "noop") data = undefined;
    }
    assert.equal(data, undefined, `row ${index}: the terminal button callback leaked`);
    if (shown.length > 1) {
      assert.doesNotMatch(finalText, /انتهت المعاني|No more meanings|Plus de sens|Keine weiteren Bedeutungen/u);
    }
    assert.equal(new Set(shown).size, shown.length, `row ${index}: a meaning was shown twice: ${shown.join(" | ")}`);
    longest = Math.max(longest, shown.length);
  }
  assert.ok(longest >= 2);
});

test("Arabic search matches the word itself, never the inside of a longer word", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "غراب", chat: { id: 17 } } }), env);
  const text = calls.find((call) => call.url.endsWith("/sendMessage")).payload.text;
  assert.match(stripDiacritics(text), /<b>الكلمة:<\/b> غراب\n/u);
  assert.match(text, /<b>المعنى:<\/b> ⲁⲃⲱⲕ(\s|$)/u);
  assert.doesNotMatch(text, /الاستغراب/u);
});

test("Arabic search preserves the exact word typed, including ة, across meanings", async () => {
  const firstCalls = [];
  fakeTelegramApi(firstCalls);
  await worker.fetch(updateRequest({ message: { text: "قوة", chat: { id: 170 } } }), env);
  const first = firstCalls.find((call) => call.url.endsWith("/sendMessage")).payload;
  assert.match(stripDiacritics(first.text), /<b>الكلمة:<\/b> قوة\n/u);
  const next = first.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
  assert.ok(next);

  const secondCalls = [];
  fakeTelegramApi(secondCalls);
  await worker.fetch(updateRequest({ callback_query: { id: "strength-next", data: next, message: { chat: { id: 170 }, message_id: 1 } } }), env);
  const second = secondCalls.find((call) => call.url.endsWith("/sendMessage")).payload;
  assert.match(stripDiacritics(second.text), /<b>الكلمة:<\/b> قوة\n/u);
});

test("Arabic meaning chains send the new Coptic word voice for each step", async () => {
  const firstCalls = [];
  globalThis.fetch = async (url, options = {}) => {
    if (isGeneratedAudio(url)) return fakeOgg();
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    firstCalls.push({ url: String(url), options, payload });
    return String(url).includes("translate_tts")
      ? new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } })
      : Response.json({ ok: true, result: { message_id: 900 } });
  };
  await worker.fetch(updateRequest({ message: { text: "قوة", chat: { id: 171 } } }), env);
  const first = firstCalls.find((call) => call.url.endsWith("/sendMessage")).payload;
  const next = first.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
  assert.ok(next?.startsWith("x|"));

  const secondCalls = [];
  globalThis.fetch = async (url, options = {}) => {
    if (isGeneratedAudio(url)) return fakeOgg();
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    secondCalls.push({ url: String(url), options, payload });
    return String(url).includes("translate_tts")
      ? new Response(new Uint8Array([4, 5, 6]), { headers: { "content-type": "audio/mpeg" } })
      : Response.json({ ok: true, result: { message_id: 901 } });
  };
  await worker.fetch(updateRequest({ callback_query: { id: "arabic-voice-next", data: next, message: { chat: { id: 171 }, message_id: 1 } } }), env);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(secondCalls.some((call) => call.url.endsWith("/sendVoice")));
});

test("an unknown word gets the no-results message", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "ظظظظظظظ", chat: { id: 21 } } }), env);
  const text = calls.find((call) => call.url.endsWith("/sendMessage")).payload.text;
  assert.match(text, /لا توجد نتائج حالياً لهذه الكلمة/u);
});

test("several different Coptic words for one Arabic word are shown one after another", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const counts = new Map();
  for (const record of records) for (const part of String(record.meaning ?? "").split(/\s*[،,]\s*/u)) {
    const word = part.trim();
    if (word && !/\s/u.test(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const word = [...counts].filter(([, count]) => count >= 3 && count <= 8).map(([w]) => w).find((w) => /^[\u0621-\u064a]+$/u.test(w));
  assert.ok(word, "no test word found");
  const shown = [];
  let calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: word, chat: { id: 22 } } }), kvEnv);
  let sent = calls.find((call) => call.url.endsWith("/sendMessage")).payload;
  for (let tap = 0; tap < 80; tap += 1) {
    shown.push(sent.text.split("\n").slice(0, 2).join("|"));
    const data = sent.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
    if (!data || data === "e" || data === "noop") break;
    calls = [];
    fakeTelegramApi(calls);
    await worker.fetch(updateRequest({ callback_query: { id: `chain-${tap}`, data, message: { chat: { id: 22 }, message_id: tap + 1, date: 1728000000 } } }), kvEnv);
    sent = calls.find((call) => call.url.endsWith("/sendMessage")).payload;
  }
  assert.ok(shown.length >= 2);
  assert.equal(new Set(shown.map((entry) => entry.split("|")[0])).size, 1, `the searched word changed: ${shown.join(" / ")}`);
  assert.equal(new Set(shown.map((entry) => entry.split("|")[1])).size, shown.length, `a counterpart repeated: ${shown.join(" / ")}`);
  assert.doesNotMatch(sent.text, /انتهت المعاني|No more meanings|Plus de sens|Keine weiteren Bedeutungen/u);
  assert.equal(sent.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data, "noop");
});

function fakeKv() {
  const store = new Map();
  const alarms = [];
  const storage = {
    get: async (key) => store.get(key),
    put: async (key, value) => { store.set(key, value); },
    delete: async (key) => store.delete(key),
    list: async ({ prefix = "", startAfter, limit } = {}) => {
      let entries = [...store].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      if (startAfter) entries = entries.filter(([key]) => key > startAfter);
      return new Map(limit ? entries.slice(0, limit) : entries);
    },
    setAlarm: async (when) => { alarms.push(when); },
  };
  const object = new UserStore({ storage }, env);
  return {
    store,
    alarms,
    object,
    idFromName: (name) => name,
    get: () => ({
      fetch: (url, options) => object.fetch(new Request(url, options)),
    }),
  };
}

async function say(envWithKv, userId, text) {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text, chat: { id: userId }, from: { id: userId } } }), envWithKv);
  return calls;
}

test("/start asks a new user for a letters-only name, then welcomes with a photo", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  let calls = await say(kvEnv, 21, "/start");
  const ask = calls.find((call) => call.url.endsWith("/sendMessage")).payload.text;
  assert.equal(ask, "مرحبًا بك! يبدو أنك تستخدم البوت لأول مرة، الرجاء إدخال اسمك بدون رموز للبدء في استخدام القاموس القبطي الناطق.");

  calls = await say(kvEnv, 21, "مينا123!");
  assert.match(calls.find((call) => call.url.endsWith("/sendMessage")).payload.text, /بدون رموز ولا أرقام/u);
  assert.ok(!calls.some((call) => call.url.endsWith("/sendPhoto")));

  calls = await say(kvEnv, 21, "مينا");
  const photo = calls.find((call) => call.url.endsWith("/sendPhoto")).payload;
  assert.equal(photo.caption, "مرحبًا بك مينا، في القاموس القبطي الناطق، تفضل الان بكتابة أي كلمة للبحث عنها.");
  assert.ok(photo.photo instanceof Blob && photo.photo.size > 1000);
  assert.equal(photo.parse_mode, "HTML");
});

test("/start greets a returning user by the saved name with the photo", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  kvEnv.USERS.store.set("user:22", { name: "بيشوي مجدي فرج" });
  const calls = await say(kvEnv, 22, "/start");
  const photo = calls.find((call) => call.url.endsWith("/sendPhoto")).payload;
  assert.match(photo.caption, /مرحبًا بك بيشوي مجدي فرج، في القاموس القبطي الناطق/u);
  // After the welcome photo, a separate organized commands menu is sent (caption limit is 1024 chars).
  const help = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload;
  assert.ok(help, "commands menu message was sent after the welcome photo");
  assert.match(help.text, /الأوامر/u);
  assert.match(help.text, /\/start/);
  assert.match(help.text, /\/random/);
  assert.doesNotMatch(help.text, /للأدمن فقط/u);
});

test("if the photo cannot be sent the welcome falls back to text", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  kvEnv.USERS.store.set("user:23", { name: "أبانوب سمير حنا" });
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), payload: typeof options.body === "string" ? JSON.parse(options.body) : null });
    if (String(url).endsWith("/sendPhoto")) return Response.json({ ok: false, description: "bad url" }, { status: 400 });
    return Response.json({ ok: true, result: true });
  };
  await worker.fetch(updateRequest({ message: { text: "/start", chat: { id: 23 }, from: { id: 23 } } }), kvEnv);
  assert.match(calls.find((call) => call.url.endsWith("/sendMessage")).payload.text, /أبانوب سمير حنا/u);
});

const edits = (calls) => calls.filter((call) => call.url.endsWith("/editMessageText")).map((call) => call.payload);
const sent = (calls) => calls.filter((call) => call.url.endsWith("/sendMessage")).map((call) => call.payload);

test("English, French and German translations search to the Coptic counterpart", async () => {
  for (const field of ["english", "translation_fr", "translation_de"]) {
    const record = records.find((item) => String(item[field] ?? "").trim());
    assert.ok(record?.[field], `missing ${field}`);
    const calls = [];
    fakeTelegramApi(calls);
    await worker.fetch(updateRequest({ message: { text: record[field], chat: { id: 151 } } }), env);
    const message = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload;
    assert.ok(message);
    const labels = field === "english" ? ["Word", "Meaning"] : field === "translation_fr" ? ["Mot", "Sens"] : ["Wort", "Bedeutung"];
    assert.ok(message.text.includes(`<b>${labels[0]}:</b> ${record[field]}`));
    assert.ok(message.text.includes(`<b>${labels[1]}:</b> ${record.coptic}`));
    assert.doesNotMatch(message.text, new RegExp(`<b>${field === "english" ? "Part of speech" : field === "translation_fr" ? "Nature" : "Wortart"}:<\\/b> ${escapeRegex(record.kind)}`, "u"));
    assert.doesNotMatch(message.text, new RegExp(`<b>${field === "english" ? "Origin" : field === "translation_fr" ? "Origine" : "Herkunft"}:<\\/b> ${escapeRegex(record.origin)}`, "u"));
  }
});

test("single-character Coptic, Arabic and Latin message searches still return word suggestions", async () => {
  for (const query of ["ⲁ", "م", "a"]) {
    const calls = [];
    fakeTelegramApi(calls);
    await worker.fetch(updateRequest({ message: { text: query, chat: { id: 153 } } }), env);
    const message = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload;
    assert.ok(message?.reply_markup?.inline_keyboard?.[0]?.[0]?.text, `no suggestions for ${query}`);
  }
});

test("two-token inline searches retain the matching dictionary row", async () => {
  const fields = ["english", "translation_fr", "translation_de"];
  let sample;
  let query;
  for (let row = 0; row < records.length && !sample; row += 1) {
    for (const field of fields) {
      const value = String(records[row]?.[field] ?? "").split(/[،,]/u)[0];
      const words = value.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/gu, " ").trim().split(" ");
      if (words.length > 1 && words.slice(0, 2).join(" ").length > 2) {
        sample = row;
        query = words.slice(0, 2).join(" ");
        break;
      }
    }
  }
  assert.notEqual(sample, undefined, "dictionary fixture must include a two-token translation");
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ inline_query: { id: "two-token-search", query, from: { id: 154 } } }), env);
  const results = calls.find((call) => call.url.endsWith("/answerInlineQuery"))?.payload?.results;
  assert.ok(results?.some((result) => result.id === String(sample)), `search for ${query} omitted row ${sample}`);
});

test("search results localize the dictionary type and origin values in English, French and German", async () => {
  const expected = {
    english: ["Part of speech:", "Origin:"],
    translation_fr: ["Nature:", "Origine:"],
    translation_de: ["Wortart:", "Herkunft:"],
  };
  for (const field of Object.keys(expected)) {
    const record = records.find((item) => item.kind === "اسم مذكر" && item.origin === "قبطي" && String(item[field] ?? "").trim());
    assert.ok(record, `missing test record for ${field}`);
    const query = firstMeaning(record[field]);
    const calls = [];
    fakeTelegramApi(calls);
    await worker.fetch(updateRequest({ message: { text: query, chat: { id: 159 } } }), env);
    const text = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload?.text ?? "";
    const language = field === "english" ? "en" : field === "translation_fr" ? "fr" : "de";
    for (const fragment of expected[field]) assert.ok(text.includes(fragment), `${field} result missing ${fragment}`);
    assert.ok(text.includes(VALUE_TRANSLATIONS[language][record.kind]));
    assert.ok(text.includes(VALUE_TRANSLATIONS[language][record.origin]));
  }
});

test("every current type and origin value has English, French and German translations", () => {
  const values = new Set(records.flatMap((record) => [record.kind, record.origin]).map((value) => String(value ?? "").trim()).filter(Boolean));
  for (const value of values) {
    for (const language of ["en", "fr", "de"]) {
      const translated = translateFieldValue(value, language);
      assert.ok(translated, `missing ${language} translation for ${value}`);
      assert.doesNotMatch(translated, /[\u0600-\u06ff]/u, `Arabic remains in ${language} translation for ${value}`);
    }
  }
  assert.equal(translateFieldValue("يوناني", "en"), "Greek");
  assert.match(translateFieldValue("فعل، صيغة مصدرية مضافة حديثًا", "en"), /verb.*verbal-noun form.*additional grammatical detail/u);
  assert.doesNotMatch(translateFieldValue("فعل ، صيغة مصدرية مضافة حديثًا", "fr"), /[\u0600-\u06ff]/u);
});

test("short inline prefixes preserve the full-scan result order", async () => {
  const foldMap = { أ: "ا", إ: "ا", آ: "ا", ٱ: "ا", ى: "ي", ة: "ه", ὲ: "ⲉ", έ: "ⲉ", ὶ: "ⲓ", ί: "ⲓ", ὸ: "ⲟ", ό: "ⲟ", ὼ: "ⲱ", ώ: "ⲱ", ὴ: "ⲏ", ή: "ⲏ", ὰ: "ⲁ", ά: "ⲁ", ὺ: "ⲩ", ύ: "ⲩ", "`": "" };
  const normalizeForPrefixTest = (value) => String(value ?? "").normalize("NFKC").toLowerCase()
    .replace(/[\u0300-\u036f\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06edـ]/gu, "")
    .replace(/[أإآٱىةὲέὶίὸόὼώὴήὰάὺύ`]/gu, (char) => foldMap[char] ?? "")
    .replace(/\s+/gu, " ").trim();
  const split = (value) => String(value ?? "").split(/\s*[،,]\s*/u).map((part) => part.trim()).filter(Boolean);

  for (const query of ["ⲁ", "ⲁⲛ"]) {
    const expected = records.flatMap((record, row) => {
      const keys = [record.coptic, record.english, ...split(record.meaning)];
      return keys.some((key) => normalizeForPrefixTest(key).startsWith(query)) ? [String(row)] : [];
    }).slice(0, 20);
    const calls = [];
    fakeTelegramApi(calls);
    await worker.fetch(updateRequest({ inline_query: { id: `short-prefix-${query}`, query, from: { id: 151 } } }), env);
    const results = calls.find((call) => call.url.endsWith("/answerInlineQuery"))?.payload?.results;
    assert.ok(results);
    assert.deepEqual(results.map((result) => result.id), expected, `unexpected matches for ${query}`);
  }
});

test("Greek search is disabled", async () => {
  const record = records.find((item) => String(item.greek ?? "").trim());
  assert.ok(record?.greek, "dictionary fixture must contain a Greek value");
  const query = String(record.greek).split(/[،,]/u)[0].trim();
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: query, chat: { id: 567 }, from: { id: 567 } } }), env);
  const text = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload?.text ?? "";
  assert.doesNotMatch(text, /<b>Word:|<b>الكلمة:/u);
  assert.equal(text.includes(record.coptic), false);
  assert.match(text, /results|نتائج/u);
});
test("a translation query does not match inside a longer phrase", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "moon", chat: { id: 152 } } }), env);
  const message = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload;
  assert.ok(message);
  assert.match(message.text, /<b>Word:<\/b> moon/u);
  assert.doesNotMatch(message.text, /new moons/u);
});

test("the next meaning button keeps English labels and caption", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const englishCandidate = records.find((record) => {
    const query = String(record.english ?? "").split(/[،,]/u)[0].trim();
    return query && records.filter((other) => String(other.english ?? "").split(/[،,]/u).map((part) => part.trim()).includes(query)).length > 1;
  });
  const englishQuery = String(englishCandidate?.english ?? "see").split(/[،,]/u)[0].trim();
  await worker.fetch(updateRequest({ message: { text: englishQuery, chat: { id: 153 } } }), env);
  const first = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload;
  assert.match(first.text, /<b>Word:<\/b>/u);
  const next = first.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data;
  assert.match(next, /^x\|/u);
  calls.length = 0;
  await worker.fetch(updateRequest({ callback_query: { id: "english-next", data: next, message: { chat: { id: 153 }, message_id: 1 } } }), env);
  const second = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload;
  assert.match(second.text, /<b>Word:<\/b>/u);
  assert.match(second.text, /<b>Meaning:<\/b>/u);
});

test("Admin can search for a specific word and record it without changing user state", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "/record_choose", chat: { id: ADMIN }, from: { id: ADMIN } } }), kvEnv);
  await worker.fetch(updateRequest({ message: { text: "ⲁⲃ", chat: { id: ADMIN }, from: { id: ADMIN } } }), kvEnv);
  const suggestion = calls.find((call) => call.url.endsWith("/sendMessage") && call.payload.reply_markup)?.payload;
  const callbackData = suggestion.reply_markup.inline_keyboard[0][0].callback_data;
  assert.match(callbackData, /^vr\|/u);
  await worker.fetch(updateRequest({ callback_query: { id: "voice-pick", from: { id: ADMIN }, data: callbackData, message: { chat: { id: ADMIN }, message_id: 1 } } }), kvEnv);
  const chosen = kvEnv.USERS.store.get(`user:${ADMIN}`).voiceRec;
  assert.equal(chosen.mode, "chosen");
  calls.length = 0;
  await worker.fetch(updateRequest({ message: { voice: { file_id: "chosen-voice", duration: 2 }, chat: { id: ADMIN }, from: { id: ADMIN } } }), kvEnv);
  assert.equal(kvEnv.USERS.store.get(`voiceid:${chosen.id}`).fileId, "chosen-voice");
  assert.equal(kvEnv.USERS.store.get(`user:${ADMIN}`).voicePick, true);
});

test("typing plain ⲉ finds headwords written with accented ὲ, and backticks are ignored", {
  skip: !records.some((record) => /ὲ/u.test(record.coptic ?? "")),
}, async () => {
  const withGrave = records.find((record) => /ὲ/u.test(record.coptic ?? ""));
  assert.ok(withGrave);
  const typed = withGrave.coptic.replace(/ὲ/gu, "ⲉ").replaceAll("`", "");
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: typed, chat: { id: 32 }, from: { id: 32 } } }), env);
  const message = calls.find((call) => call.url.endsWith("/sendMessage")).payload;
  assert.doesNotMatch(message.text, /لم أجد نتائج/u);
});

const ADMIN = 813894692;

async function asUser(kvEnv, id, message, extra = {}) {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { chat: { id }, from: { id }, ...message }, ...extra }), kvEnv);
  return calls;
}

async function adminCallback(kvEnv, id, data) {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({
    callback_query: { id: "bc1", data, from: { id }, message: { message_id: 600, chat: { id }, text: "x" } },
  }), kvEnv);
  return calls;
}

function seedUsers(kvEnv, ids) {
  for (const id of ids) kvEnv.USERS.store.set(`user:${id}`, { name: `user ${id}` });
}

test("only the admin can start a broadcast", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = await asUser(kvEnv, 555, { text: "/broadcast" });
  assert.doesNotMatch(sent(calls)[0].text, /أرسل الآن الرسالة/u);
  assert.equal(kvEnv.USERS.store.get(`user:${555}`)?.bc, undefined);
});

test("admin broadcast: prompt, capture any message, confirm, then deliver in batches with a report", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedUsers(kvEnv, [101, 102, 103, ADMIN]);

  let calls = await asUser(kvEnv, ADMIN, { text: "/broadcast" });
  assert.match(sent(calls)[0].text, /أرسل الآن الرسالة/u);

  calls = await asUser(kvEnv, ADMIN, { message_id: 77, photo: [{ file_id: "p" }], caption: "إعلان" });
  const confirm = sent(calls)[0];
  assert.match(confirm.text, /إلى 3 مستخدم/u);
  assert.equal(confirm.reply_to_message_id, 77);
  assert.deepEqual(confirm.reply_markup.inline_keyboard[0].map((b) => b.callback_data), ["bc|go", "bc|no"]);

  calls = await adminCallback(kvEnv, ADMIN, "bc|go");
  assert.match(edits(calls)[0].text, /بدأ الإرسال إلى 3 مستخدم/u);
  assert.equal(kvEnv.USERS.alarms.length, 1);

  calls = [];
  fakeTelegramApi(calls);
  await kvEnv.USERS.object.alarm();
  const copies = calls.filter((call) => call.url.endsWith("/copyMessage")).map((call) => call.payload);
  assert.deepEqual(copies.map((c) => String(c.chat_id)).sort(), ["101", "102", "103"]);
  assert.ok(copies.every((c) => c.from_chat_id === ADMIN && c.message_id === 77));
  assert.match(sent(calls).at(-1).text, /اكتمل الإرسال[^]*وصلت إلى: 3/u);
  assert.equal(kvEnv.USERS.store.get("broadcast"), undefined);
});

test("broadcast marks blocked users, skips them next time, and backs off on rate limits", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedUsers(kvEnv, [201, 202, 203]);
  await asUser(kvEnv, ADMIN, { text: "/broadcast" });
  await asUser(kvEnv, ADMIN, { message_id: 9, text: "مرحبا بالجميع" });
  await adminCallback(kvEnv, ADMIN, "bc|go");

  const calls = [];
  let limited = false;
  globalThis.fetch = async (url, options = {}) => {
    const payload = options.body ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), payload });
    if (String(url).endsWith("/copyMessage")) {
      if (payload.chat_id === "201") return Response.json({ ok: false, error_code: 403, description: "blocked" }, { status: 403 });
      if (payload.chat_id === "203" && !limited) {
        limited = true;
        return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 3 } }, { status: 429 });
      }
    }
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  await kvEnv.USERS.object.alarm();
  assert.equal(kvEnv.USERS.store.get("user:201").blocked, true);
  assert.equal(kvEnv.USERS.store.get("broadcast").queue.length, 1);
  assert.ok(kvEnv.USERS.alarms.at(-1) - Date.now() >= 3000);

  // The 429 retry_after gate (job.nextAt) is real: simulate the alarm firing
  // after the scheduled delay by clearing it.
  kvEnv.USERS.store.get("broadcast").nextAt = 0;
  await kvEnv.USERS.object.alarm();
  assert.equal(kvEnv.USERS.store.get("broadcast"), undefined);
  const report = calls.filter((call) => call.url.endsWith("/sendMessage")).at(-1).payload.text;
  assert.match(report, /وصلت إلى: 2[^]*تعذّر الإرسال: 1[^]*استُبعدت بسبب منع البوت \(403\): 1/u);

  await asUser(kvEnv, ADMIN, { text: "/broadcast" });
  const again = await asUser(kvEnv, ADMIN, { message_id: 10, text: "again" });
  assert.match(sent(again)[0].text, /إلى 2 مستخدم/u);
});

test("a quiz poll that cannot be copied is recreated for each recipient with its answer key", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedUsers(kvEnv, [501]);
  await asUser(kvEnv, ADMIN, { text: "/broadcast" });
  const poll = {
    id: "poll-id",
    question: "ما معنى الكلمة؟",
    options: [{ text: "الأول" }, { text: "الثاني" }],
    is_anonymous: false,
    type: "quiz",
    allows_multiple_answers: false,
    correct_option_ids: [1],
    explanation: "الإجابة الثانية صحيحة",
  };
  const captured = await asUser(kvEnv, ADMIN, { message_id: 88, poll });
  assert.match(sent(captured)[0].text, /هل تريد التأكيد/u);
  await adminCallback(kvEnv, ADMIN, "bc|go");

  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const payload = options.body ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), payload });
    if (String(url).endsWith("/copyMessage")) {
      return Response.json({ ok: false, error_code: 400, description: "Quiz poll cannot be copied" }, { status: 400 });
    }
    return Response.json({ ok: true, result: { message_id: 1 } });
  };

  await kvEnv.USERS.object.alarm();
  const sendPoll = calls.find((call) => call.url.endsWith("/sendPoll"))?.payload;
  assert.ok(sendPoll);
  assert.equal(String(sendPoll.chat_id), "501");
  assert.equal(sendPoll.question, poll.question);
  assert.deepEqual(sendPoll.options, [{ text: "الأول" }, { text: "الثاني" }]);
  assert.equal(sendPoll.type, "quiz");
  assert.deepEqual(sendPoll.correct_option_ids, [1]);
  assert.equal(kvEnv.USERS.store.get("broadcast"), undefined);
  assert.match(calls.find((call) => call.url.endsWith("/sendMessage"))?.payload.text, /وصلت إلى: 1/u);
});

test("a content-related 400 failure is reported but does not mark recipients as blocked", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedUsers(kvEnv, [511]);
  await asUser(kvEnv, ADMIN, { text: "/broadcast" });
  await asUser(kvEnv, ADMIN, { message_id: 89, document: { file_id: "doc" } });
  await adminCallback(kvEnv, ADMIN, "bc|go");

  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const payload = options.body ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), payload });
    return Response.json({ ok: false, error_code: 400, description: "Message can't be copied" }, { status: 400 });
  };
  await kvEnv.USERS.object.alarm();

  assert.notEqual(kvEnv.USERS.store.get("user:511").blocked, true);
  const report = calls.find((call) => call.url.endsWith("/sendMessage"))?.payload.text;
  assert.match(report, /تعذّر الإرسال: 1/u);
  assert.match(report, /Message can't be copied/u);
});

test("voice and document broadcasts use Telegram's type-preserving copy method", async () => {
  for (const payload of [
    { voice: { file_id: "voice-file" } },
    { document: { file_id: "document-file", file_name: "dictionary.pdf" } },
  ]) {
    const kvEnv = { ...env, USERS: fakeKv() };
    seedUsers(kvEnv, [521]);
    await asUser(kvEnv, ADMIN, { text: "/broadcast" });
    const captured = await asUser(kvEnv, ADMIN, { message_id: 90, ...payload });
    assert.match(sent(captured)[0].text, /هل تريد التأكيد/u);
    await adminCallback(kvEnv, ADMIN, "bc|go");

    const calls = [];
    fakeTelegramApi(calls);
    await kvEnv.USERS.object.alarm();
    const copy = calls.find((call) => call.url.endsWith("/copyMessage"))?.payload;
    assert.ok(copy);
    assert.equal(copy.chat_id, "521");
    assert.equal(copy.message_id, 90);
  }
});

test("temporary network failures retry the same recipient and keep the broadcast alive", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedUsers(kvEnv, [531]);
  await asUser(kvEnv, ADMIN, { text: "/broadcast" });
  await asUser(kvEnv, ADMIN, { message_id: 91, text: "رسالة" });
  await adminCallback(kvEnv, ADMIN, "bc|go");

  let attempts = 0;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const payload = options.body ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), payload });
    if (String(url).endsWith("/copyMessage") && attempts++ === 0) throw new Error("temporary connection reset");
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  await kvEnv.USERS.object.alarm();
  assert.deepEqual(kvEnv.USERS.store.get("broadcast").queue, ["531"]);
  assert.equal(kvEnv.USERS.store.get("broadcast").retryCount, 1);
  assert.ok(kvEnv.USERS.alarms.at(-1) > Date.now());

  // Same retry gate as above: the second alarm fires after the backoff.
  kvEnv.USERS.store.get("broadcast").nextAt = 0;
  await kvEnv.USERS.object.alarm();
  assert.equal(kvEnv.USERS.store.get("broadcast"), undefined);
  assert.equal(calls.filter((call) => call.url.endsWith("/copyMessage")).length, 2);
  assert.match(calls.find((call) => call.url.endsWith("/sendMessage"))?.payload.text, /وصلت إلى: 1/u);
});

test("cancel and non-admin confirmation do nothing harmful", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedUsers(kvEnv, [301]);
  await asUser(kvEnv, ADMIN, { text: "/broadcast" });
  await asUser(kvEnv, ADMIN, { message_id: 5, text: "رسالة" });

  let calls = await adminCallback(kvEnv, 999, "bc|go");
  assert.ok(!calls.some((call) => call.url.endsWith("/editMessageText")));
  assert.equal(kvEnv.USERS.store.get("broadcast"), undefined);

  calls = await adminCallback(kvEnv, ADMIN, "bc|no");
  assert.match(edits(calls)[0].text, /تم إلغاء/u);
  assert.equal(kvEnv.USERS.store.get("broadcast"), undefined);
  assert.equal(kvEnv.USERS.alarms.length, 0);
});

test("first-contact DO registration overlaps search preparation without sending early", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const gate = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
  };
  const registerStarted = gate();
  const assetsStarted = gate();
  const releaseRegister = gate();
  const releaseAssets = gate();
  const originalGet = kvEnv.USERS.get.bind(kvEnv.USERS);
  kvEnv.USERS.get = (id) => {
    const stub = originalGet(id);
    return {
      fetch: async (url, options) => {
        const payload = JSON.parse(options.body);
        const response = await stub.fetch(url, options);
        if (payload.op === "register") {
          registerStarted.resolve();
          await releaseRegister.promise;
        }
        return response;
      },
    };
  };
  kvEnv.ASSETS = {
    fetch: async (url) => {
      const response = await fakeAssets.fetch(url);
      if (new URL(url).pathname.startsWith("/search-index/")) {
        assetsStarted.resolve();
        await releaseAssets.promise;
      }
      return response;
    },
  };

  const requestPromise = worker.fetch(updateRequest({
    message: { text: "qzparalleltest", chat: { id: 2401, type: "private" }, from: { id: 2401, first_name: "Test" } },
  }), kvEnv);
  try {
    const bothStarted = await Promise.race([
      Promise.all([registerStarted.promise, assetsStarted.promise]).then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 1000)),
    ]);
    assert.equal(bothStarted, true, "search preparation should start while the registration call is pending");
    assert.equal(calls.length, 0, "the bot must not send a message until registration state is known");
  } finally {
    releaseRegister.resolve();
    releaseAssets.resolve();
  }

  const response = await requestPromise;
  assert.equal(response.status, 200);
  assert.ok(calls.some((call) => call.url.endsWith("/sendMessage")));
});

test("anyone who messages the bot is registered so broadcasts can reach them", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  await asUser(kvEnv, 401, { text: TEST_QUERY });
  assert.ok(kvEnv.USERS.store.get("user:401").firstSeen);
});

test("admin is told when a new user joins, once, with name, username and total", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const first = await asUser(kvEnv, 701, { text: TEST_QUERY, from: { id: 701, first_name: "مينا", last_name: "جرجس", username: "mina_g" } });
  assert.equal(first.notices.length, 1);
  assert.match(first.notices[0].text, /انضم مستخدم جديد/u);
  assert.match(first.notices[0].text, /مينا جرجس/u);
  assert.match(first.notices[0].text, /@mina_g/u);
  assert.match(first.notices[0].text, /<code>701<\/code>/u);
  assert.match(first.notices[0].text, /إجمالي المستخدمين: 1/u);

  const again = await asUser(kvEnv, 701, { text: TEST_QUERY, from: { id: 701, first_name: "مينا" } });
  assert.equal(again.notices, undefined);

  const second = await asUser(kvEnv, 702, { text: "/start", from: { id: 702, first_name: "بيشوي" } });
  assert.match(second.notices[0].text, /إجمالي المستخدمين: 2/u);
});

test("admin gets the registered name when a user completes registration; the admin's own messages announce nothing", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  await asUser(kvEnv, 703, { text: "/start", from: { id: 703, first_name: "x" } });
  const done = await asUser(kvEnv, 703, { text: "أبانوب سمير حنا", from: { id: 703, first_name: "x" } });
  assert.match(done.notices[0].text, /أكمل التسجيل: <b>أبانوب سمير حنا<\/b>/u);

  const own = await asUser(kvEnv, ADMIN, { text: TEST_QUERY, from: { id: ADMIN, first_name: "owner" } });
  assert.equal(own.notices, undefined);
});

test("the dictionary writes the jinkim as a combining mark, never as a spaced backtick, and keeps phrase spaces", () => {
  const coptic = records.map((record) => String(record.coptic ?? ""));
  assert.equal(coptic.filter((word) => word.includes("`")).length, 0);
  assert.ok(coptic.includes(JINKIM_WORD));
  assert.ok(coptic.some((word) => /\S \S/u.test(word)));
  assert.equal(coptic.filter((word) => /\s{2,}|^\s|\s$/u.test(word)).length, 0);
});

test("searching without the jinkim, with a backtick, or with the combining mark finds the same word", async () => {
  for (const typed of [JINKIM_PLAIN, JINKIM_BACKTICK, JINKIM_WORD]) {
    const calls = [];
    fakeTelegramApi(calls);
    await worker.fetch(updateRequest({ message: { text: typed, chat: { id: 811 }, from: { id: 811 } } }), env);
    const text = sent(calls)[0].text;
    assert.doesNotMatch(text, /لم أجد نتائج/u, typed);
  }
});

test("every word has a permanent id; the same spelling shares one id and different spellings never do", () => {
  const byKey = new Map();
  for (const record of records) {
    const word = String(record.coptic ?? "").trim();
    if (!word) { assert.equal(record.id, undefined); continue; }
    assert.ok(Number.isInteger(record.id) && record.id > 0, word);
    const key = word.normalize("NFC").toLowerCase();
    if (byKey.has(key)) assert.equal(byKey.get(key), record.id, word);
    byKey.set(key, record.id);
  }
  assert.equal(new Set(byKey.values()).size, byKey.size);
});

test("old row-number recordings are moved to the word's id and keep working after rows move", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const index = records.indexOf(TEST_RECORD);
  const id = records[index].id;
  kvEnv.USERS.store.set(`voice:${index}`, { fileId: "legacy-file" });
  kvEnv.USERS.store.set("voice:cursor", 5);
  await kvEnv.USERS.object.migrateLegacyVoices();
  assert.equal(kvEnv.USERS.store.get(`voiceid:${id}`).fileId, "legacy-file");
  assert.equal(kvEnv.USERS.store.get(`voice:${index}`), undefined);
  assert.equal(kvEnv.USERS.store.get("voice:cursor"), undefined);
  const calls = [];
  fakeTelegramApi(calls);
  // Existing user: the word voice is what this test measures — a brand-new
  // user would get the welcome how-to voice first (test/welcome-voice.test.js).
  kvEnv.USERS.store.set("user:12", { name: "user 12" });
  await worker.fetch(updateRequest({ message: { text: TEST_QUERY, chat: { id: 12 }, from: { id: 12 } } }), kvEnv);
  assert.equal(calls.find((call) => call.url.endsWith("/sendVoice"))?.payload.voice, "legacy-file");
});

// ---- Drive archive (Google Apps Script) ----
const SCRIPT_URL = "https://script.google.com/macros/s/AKfycbTESTID/exec";

function driveWorld({ scriptReply } = {}) {
  const calls = [];
  const state = { reply: scriptReply ?? ((body) => ({ ok: true, file_id: `drive-${body.id}`, url: `https://drive.example/${body.id}` })) };
  globalThis.fetch = async (url, options = {}) => {
    url = String(url);
    const body = typeof options.body === "string" ? JSON.parse(options.body) : null;
    calls.push({ url, payload: body });
    if (url.includes("/getFile")) return Response.json({ ok: true, result: { file_path: "voice/file_1.oga" } });
    if (url.includes("/file/bot")) return new Response(new Uint8Array([79, 103, 103, 83, 1, 2, 3, 4]));
    if (url.startsWith(SCRIPT_URL)) {
      const reply = state.reply(body);
      return typeof reply === "string" ? new Response(reply, { status: 200 }) : Response.json(reply);
    }
    return Response.json({ ok: true, result: { message_id: 1 } });
  };
  return { calls, state };
}

const adminSay = (kvEnv, message, ctx) =>
  worker.fetch(updateRequest({ message: { chat: { id: ADMIN }, from: { id: ADMIN }, ...message } }), kvEnv, ctx);

function driveEnv(extra = {}) {
  return { ...env, USERS: fakeKv(), APPS_SCRIPT_URL: SCRIPT_URL, ...extra };
}

test("a recording is uploaded to Drive with its permanent id and the link is remembered", async () => {
  const kvEnv = driveEnv();
  const { calls } = driveWorld();
  await adminSay(kvEnv, { text: "/record" });
  const id = kvEnv.USERS.store.get(`user:${ADMIN}`).voiceRec.id;
  await adminSay(kvEnv, { voice: { file_id: "TG-1", duration: 4 } });

  const post = calls.find((call) => call.url === SCRIPT_URL);
  assert.equal(post.payload.action, "upload");
  assert.equal(post.payload.by.id, String(ADMIN));
  assert.ok(post.payload.by.name.length > 0);
  assert.equal(post.payload.id, id);
  assert.equal(post.payload.file_id, "TG-1");
  assert.ok(post.payload.word.length > 0);
  assert.equal(post.payload.audio_base64, btoa(String.fromCharCode(79, 103, 103, 83, 1, 2, 3, 4)));
  assert.deepEqual(kvEnv.USERS.store.get(`voiceid:${id}`).drive.url, `https://drive.example/${id}`);
});

function withGithub(status) {
  const inner = globalThis.fetch;
  const github = [];
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).startsWith("https://api.github.com/")) {
      github.push({ url: String(url), headers: options.headers, payload: JSON.parse(options.body) });
      return new Response(null, { status });
    }
    return inner(url, options);
  };
  return github;
}

test("with the GitHub secrets a new recording is handed to the compress workflow instead of a direct upload", async () => {
  const kvEnv = driveEnv({ GITHUB_DISPATCH_TOKEN: "ghp_test", CALLBACK_SECRET: "cb-secret" });
  const { calls } = driveWorld();
  const github = withGithub(204);
  await adminSay(kvEnv, { text: "/record" });
  const id = kvEnv.USERS.store.get(`user:${ADMIN}`).voiceRec.id;
  await adminSay(kvEnv, { voice: { file_id: "TG-GH", duration: 3 } });
  assert.equal(github.length, 1);
  assert.match(github[0].url, /\/repos\/[^/]+\/[^/]+\/dispatches$/u);
  assert.equal(github[0].headers.authorization, "Bearer ghp_test");
  assert.equal(github[0].payload.event_type, "voice-recorded");
  assert.equal(github[0].payload.client_payload.id, id);
  assert.equal(github[0].payload.client_payload.fileId, "TG-GH");
  assert.equal(github[0].payload.client_payload.by.id, String(ADMIN));
  assert.ok(!calls.some((call) => call.url === SCRIPT_URL), "no direct upload while the workflow handles it");
});

test("if GitHub refuses the dispatch the recording is uploaded directly as before", async () => {
  const kvEnv = driveEnv({ GITHUB_DISPATCH_TOKEN: "ghp_test", CALLBACK_SECRET: "cb-secret" });
  const { calls } = driveWorld();
  withGithub(401);
  await adminSay(kvEnv, { text: "/record" });
  await adminSay(kvEnv, { voice: { file_id: "TG-GH2", duration: 3 } });
  assert.ok(calls.some((call) => call.url === SCRIPT_URL && call.payload.action === "upload"));
  const key = [...kvEnv.USERS.store.keys()].find((item) => item.startsWith("voiceid:"));
  assert.ok(kvEnv.USERS.store.get(key).drive.url);
});

test("/voice-drive stores the Drive link of the compressed recording and needs the shared secret", async () => {
  const kvEnv = driveEnv({ GITHUB_DISPATCH_TOKEN: "ghp_test", CALLBACK_SECRET: "cb-secret" });
  driveWorld();
  withGithub(204);
  await adminSay(kvEnv, { text: "/record" });
  const id = kvEnv.USERS.store.get(`user:${ADMIN}`).voiceRec.id;
  await adminSay(kvEnv, { voice: { file_id: "TG-CB", duration: 3 } });
  const key = `voiceid:${id}`;
  assert.equal(kvEnv.USERS.store.get(key).drive, undefined);

  const callback = (secret, extra = {}) => worker.fetch(new Request("https://bot.example/voice-drive", {
    method: "POST",
    headers: { "content-type": "application/json", ...(secret ? { "x-callback-secret": secret } : {}) },
    body: JSON.stringify({ id, fileId: "TG-CB", drive: { url: "https://drive.example/new", fileId: "drive-new" }, ...extra }),
  }), kvEnv);
  assert.equal((await callback(null)).status, 403);
  assert.equal((await callback("wrong")).status, 403);
  assert.equal(kvEnv.USERS.store.get(key).drive, undefined);
  assert.equal((await callback("cb-secret", { fileId: "" })).status, 400);
  assert.equal((await callback("cb-secret")).status, 200);
  assert.equal(kvEnv.USERS.store.get(key).drive.url, "https://drive.example/new");
  // A link for an older recording must not overwrite the current one.
  await callback("cb-secret", { fileId: "TG-OLD", drive: { url: "https://drive.example/stale", fileId: "x" } });
  assert.equal(kvEnv.USERS.store.get(key).drive.url, "https://drive.example/new");
});

test("/export-voices lists recorded voice ids behind the shared secret", async () => {
  const kvEnv = { ...env, USERS: fakeKv(), CALLBACK_SECRET: "cb-secret" };
  kvEnv.USERS.store.set("voiceid:12", { fileId: "TG-12", duration: 2 });
  kvEnv.USERS.store.set("voiceid:34", { fileId: "TG-34", duration: 3 });
  const call = (secret) => worker.fetch(new Request(
    `https://bot.example/export-voices${secret ? `?secret=${secret}` : ""}`,
  ), kvEnv);
  assert.equal((await call(null)).status, 403);
  assert.equal((await call("wrong")).status, 403);
  const ok = await call("cb-secret");
  assert.equal(ok.status, 200);
  assert.deepEqual((await ok.json()).voices, [{ id: 12 }, { id: 34 }]);
  // No secret configured at all: also 403, never 200.
  const noSecretEnv = { ...env, USERS: fakeKv() };
  noSecretEnv.USERS.store.set("voiceid:12", { fileId: "TG-12", duration: 2 });
  assert.equal((await worker.fetch(new Request("https://bot.example/export-voices?secret=cb-secret"), noSecretEnv)).status, 403);
});

test("/export-voice serves the recording bytes behind the shared secret", async () => {
  const kvEnv = { ...env, USERS: fakeKv(), CALLBACK_SECRET: "cb-secret" };
  kvEnv.USERS.store.set("voiceid:12", { fileId: "TG-12", duration: 2 });
  const ogg = new Uint8Array([79, 103, 103, 83, 9, 9, 9]);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/getFile")) return Response.json({ ok: true, result: { file_path: "voice/file_12.oga" } });
    if (String(url).includes("/file/bot")) return new Response(ogg, { headers: { "content-type": "audio/ogg" } });
    return Response.json({ ok: true, result: {} });
  };
  try {
    const call = (id, secret) => worker.fetch(new Request(
      `https://bot.example/export-voice/${id}${secret ? `?secret=${secret}` : ""}`,
    ), kvEnv);
    assert.equal((await call(12, null)).status, 403);
    assert.equal((await call(12, "wrong")).status, 403);
    const ok = await call(12, "cb-secret");
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "audio/ogg");
    assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), ogg);
    assert.equal((await call(99, "cb-secret")).status, 404);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("uploading runs after the reply when the platform provides waitUntil", async () => {
  const kvEnv = driveEnv();
  const { calls } = driveWorld();
  const pending = [];
  const ctx = { waitUntil: (promise) => pending.push(promise) };
  await adminSay(kvEnv, { text: "/record" }, ctx);
  await adminSay(kvEnv, { voice: { file_id: "TG-2", duration: 1 } }, ctx);
  assert.ok(pending.length >= 1); // handed to the platform (plus the request counter's batched write)
  await Promise.all(pending);
  const id = [...kvEnv.USERS.store.keys()].find((key) => key.startsWith("voiceid:"));
  assert.ok(kvEnv.USERS.store.get(id).drive.url);
  assert.ok(calls.some((call) => call.url === SCRIPT_URL));
});

test("a failed upload keeps the recording, warns the admin, and /syncdrive retries it", async () => {
  const kvEnv = driveEnv();
  const world = driveWorld({ scriptReply: () => ({ ok: false, error: "unauthorized" }) });
  await adminSay(kvEnv, { text: "/record" });
  await adminSay(kvEnv, { voice: { file_id: "TG-3", duration: 2 } });
  const key = [...kvEnv.USERS.store.keys()].find((item) => item.startsWith("voiceid:"));
  assert.equal(kvEnv.USERS.store.get(key).fileId, "TG-3");
  assert.equal(kvEnv.USERS.store.get(key).drive, undefined);
  const warning = world.calls.filter((call) => call.url.endsWith("/sendMessage")).map((call) => call.payload.text).find((text) => /تعذّر رفع/u.test(text));
  assert.match(warning, /unauthorized/u);

  world.state.reply = (body) => ({ ok: true, file_id: "drive-ok", url: `https://drive.example/${body.id}` });
  world.calls.length = 0;
  await adminSay(kvEnv, { text: "/syncdrive" });
  assert.ok(kvEnv.USERS.store.get(key).drive.url);
  const report = world.calls.filter((call) => call.url.endsWith("/sendMessage")).at(-1).payload.text;
  assert.match(report, /تم رفع 1/u);
  assert.match(report, /كل التسجيلات مرفوعة/u);
});

test("an HTML answer from Apps Script (wrong deployment) gives a clear reason", async () => {
  const kvEnv = driveEnv();
  const world = driveWorld({ scriptReply: () => "<!DOCTYPE html><html>Sign in</html>" });
  await adminSay(kvEnv, { text: "/record" });
  await adminSay(kvEnv, { voice: { file_id: "TG-4", duration: 2 } });
  const warning = world.calls.filter((call) => call.url.endsWith("/sendMessage")).map((call) => call.payload.text).find((text) => /تعذّر رفع/u.test(text));
  assert.match(warning, /New version/u);
});

test("without Drive settings nothing is uploaded and no warning is sent", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const world = driveWorld();
  await adminSay(kvEnv, { text: "/record" });
  await adminSay(kvEnv, { voice: { file_id: "TG-5", duration: 2 } });
  assert.ok(!world.calls.some((call) => call.url === SCRIPT_URL));
  assert.ok(!world.calls.some((call) => /تعذّر رفع/u.test(call.payload?.text ?? "")));
});

test("/setdrive needs only the link and rejects bad input", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const world = driveWorld({ scriptReply: () => ({ ok: true, folder: { name: "Coptic Dictionary Voices", url: "https://drive.example/f" }, sheet: { name: "Dictionary", tab: "Ban" } }) });
  await adminSay(kvEnv, { message_id: 321, text: `/setdrive ${SCRIPT_URL}` });
  assert.deepEqual(kvEnv.USERS.store.get("drive-config"), { url: SCRIPT_URL });
  assert.ok(world.calls.some((call) => call.url === SCRIPT_URL && call.payload.action === "ping"));
  const status = world.calls.filter((call) => call.url.endsWith("/sendMessage")).at(-1).payload.text;
  assert.match(status, /Coptic Dictionary Voices/u);

  const other = { ...env, USERS: fakeKv() };
  await adminSay(other, { message_id: 322, text: "/setdrive https://example.com/x" });
  assert.equal(other.USERS.store.get("drive-config"), undefined);
});

test("/setdrive overrides a stale APPS_SCRIPT_URL secret", async () => {
  const staleUrl = "https://script.google.com/macros/s/OLD_DEPLOYMENT/exec";
  const kvEnv = driveEnv({ APPS_SCRIPT_URL: staleUrl });
  const world = driveWorld();
  await adminSay(kvEnv, { message_id: 323, text: `/setdrive ${SCRIPT_URL}` });
  assert.deepEqual(kvEnv.USERS.store.get("drive-config"), { url: SCRIPT_URL });
  assert.ok(world.calls.some((call) => call.url === SCRIPT_URL && call.payload.action === "ping"));
  assert.ok(!world.calls.some((call) => call.url === staleUrl));
});

test("/setdrive reset removes the override and falls back to APPS_SCRIPT_URL", async () => {
  const kvEnv = driveEnv();
  kvEnv.USERS.store.set("drive-config", { url: "https://script.google.com/macros/s/OLD_DEPLOYMENT/exec" });
  const world = driveWorld();
  await adminSay(kvEnv, { message_id: 324, text: "/setdrive reset" });
  assert.equal(kvEnv.USERS.store.get("drive-config"), null);
  assert.ok(world.calls.some((call) => call.url === SCRIPT_URL && call.payload.action === "ping"));
});

test("/drive explains how to connect when nothing is configured, and only the admin can use these commands", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const world = driveWorld();
  await adminSay(kvEnv, { text: "/drive" });
  assert.match(world.calls.find((call) => call.url.endsWith("/sendMessage")).payload.text, /\/setdrive/u);

  const stranger = await asUser(kvEnv, 4242, { text: "/setdrive " + SCRIPT_URL + " x" });
  assert.equal(kvEnv.USERS.store.get("drive-config"), undefined);
  assert.ok(stranger.length >= 0);
});

// ---- User directory (Apps Script "User" tab) ----
test("a new user's name, username and id are sent to the User tab; a changed username is sent again", async () => {
  const kvEnv = driveEnv();
  const world = driveWorld();
  const from = { id: 5001, first_name: "مينا", last_name: "جرجس", username: "mina_g" };
  await worker.fetch(updateRequest({ message: { text: "/start", chat: { id: 5001, type: "private" }, from } }), kvEnv);
  const push = world.calls.find((call) => call.url === SCRIPT_URL && call.payload.action === "users");
  const row = push.payload.users[0];
  assert.deepEqual([row.id, row.name, row.username, row.registered_at], ["5001", "مينا جرجس", "mina_g", ""]);
  assert.ok(row.joined_at);

  world.calls.length = 0;
  await worker.fetch(updateRequest({ message: { text: "مرحبا1", chat: { id: 5001, type: "private" }, from } }), kvEnv);
  assert.ok(!world.calls.some((call) => call.payload?.action === "users"));
  await worker.fetch(updateRequest({ message: { text: "مرحبا1", chat: { id: 5001, type: "private" }, from: { ...from, username: "mina_new" } } }), kvEnv);
  assert.equal(world.calls.find((call) => call.payload?.action === "users").payload.users[0].username, "mina_new");
});

test("finishing registration sends the registered full name", async () => {
  const kvEnv = driveEnv();
  const world = driveWorld();
  const from = { id: 5002, first_name: "J", username: "j_user" };
  const say2 = (text) => worker.fetch(updateRequest({ message: { text, chat: { id: 5002, type: "private" }, from } }), kvEnv);
  await say2("/start");
  await say2("مينا جرجس بشرى");
  const pushes = world.calls.filter((call) => call.payload?.action === "users");
  assert.equal(pushes.at(-1).payload.users[0].name, "مينا جرجس بشرى");
  assert.ok(pushes.at(-1).payload.users[0].registered_at);
});

test("/syncusers pushes existing users in batches, reading old users' Telegram profile once", async () => {
  const kvEnv = driveEnv();
  const world = driveWorld();
  kvEnv.USERS.store.set("user:6001", { firstSeen: "2026-10-01T00:00:00Z", name: "بيشوي مجدي فرج" });
  kvEnv.USERS.store.set("user:6002", { firstSeen: "2026-10-02T00:00:00Z", tgName: "Mark", username: "mark" });
  const origin = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).endsWith("/getChat")) return Response.json({ ok: true, result: { first_name: "Bishoy", username: "bishoy_m" } });
    return origin(url, options);
  };
  await adminSay(kvEnv, { text: "/syncusers" });
  const push = world.calls.find((call) => call.payload?.action === "users");
  assert.deepEqual(push.payload.users.map((user) => [user.id, user.name, user.username]), [["6001", "بيشوي مجدي فرج", "bishoy_m"], ["6002", "Mark", "mark"]]);
  assert.equal(kvEnv.USERS.store.get("user:6001").username, "bishoy_m");
});

// ---- Inline mode ----
async function inline(query, id = "q1") {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ inline_query: { id, from: { id: 77 }, query, offset: "" } }), env);
  return calls.find((call) => call.url.endsWith("/answerInlineQuery"))?.payload;
}

test("inline: a word returns IPA Reader audio with the entry as the message to send", async () => {
  const answer = await inline("غراب");
  assert.equal(answer.inline_query_id, "q1");
  assert.ok(answer.results.length >= 1 && answer.results.length <= 20);
  const first = answer.results[0];
  assert.equal(first.type, "audio");
  assert.ok(first.title && first.id.length <= 64);
  assert.match(first.audio_url, /raw\.githubusercontent\.com\/abr429701-oss\/coptic-dictionary-bot\/audio\//u);
  assert.equal(answer.is_personal, false);
  assert.ok(answer.cache_time >= 60);
});

test("inline: one or two letters list words that start with them; empty shows a tip", async () => {
  const short = await inline("ⲁⲃ", "q2");
  assert.ok(short.results.length > 1);
  assert.ok(short.results.every((item) => item.type === "audio" || /^ⲁⲃ/u.test(item.title.replaceAll("`", "").toLowerCase()) || item.description));
  const empty = await inline("", "q3");
  assert.deepEqual(empty.results, []); // placeholder only, no list above the input
  const none = await inline("zzzzqqq", "q4");
  assert.deepEqual(none.results, []);
});

// ---- Daily request counter ----
test("every request is counted per UTC day, /usage reports it, and the admin is alerted at thresholds", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const today = new Date().toISOString().slice(0, 10);
  kvEnv.USERS.store.set(`usage:${today}`, 49995);
  for (let index = 0; index < 25; index += 1) {
    await worker.fetch(new Request("https://bot.example/health"), kvEnv);
  }
  await new Promise((resolve) => setTimeout(resolve, 20)); // the batched write runs in the background
  const counted = kvEnv.USERS.store.get(`usage:${today}`);
  assert.ok(counted > 49995 && counted <= 50050, `counted ${counted}`);
  const alert = calls.map((call) => call.payload?.text ?? "").find((text) => /تنبيه الاستخدام/u.test(text));
  assert.ok(alert, "expected the 50% alert");
  assert.match(alert, /50,0\d\d|49,9\d\d|50,/u);

  calls.length = 0;
  await adminSay(kvEnv, { text: "/usage" });
  const report = calls.find((call) => call.url.endsWith("/sendMessage")).payload.text;
  assert.match(report, /طلبات البوت اليوم/u);
  assert.match(report, /من 100,000/u);
  assert.match(report, /المتبقي/u);
  assert.match(report, /بتوقيت القاهرة/u);
});

test("only the admin can read /usage", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = await say(kvEnv, 4242, "/usage");
  assert.ok(!calls.some((call) => /طلبات البوت اليوم/u.test(call.payload?.text ?? "")));
});

test("inline: a recorded word is offered as its voice without a caption", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const record = findCopticRecord("ⲁⲃⲱⲕ");
  kvEnv.USERS.store.set(`voiceid:${record.id}`, { fileId: "VOICE-FILE-1" });
  await worker.fetch(updateRequest({ inline_query: { id: "v1", from: { id: 77 }, query: "ⲁⲃⲱⲕ", offset: "" } }), kvEnv);
  const answer = calls.find((call) => call.url.endsWith("/answerInlineQuery")).payload;
  const voice = answer.results.find((item) => item.type === "voice");
  assert.equal(voice.voice_file_id, "VOICE-FILE-1");
  assert.equal(voice.caption, undefined);
  assert.equal(voice.parse_mode, "HTML");
  assert.ok(voice.title.startsWith("🔊"));
  assert.ok(answer.results.some((item) => item.type === "article") || answer.results.length === 1);
});

test("inline: if Telegram rejects a stored recording, the answer is repeated as text only", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const payload = typeof options.body === "string" ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), payload });
    if (String(url).endsWith("/answerInlineQuery") && payload.results.some((item) => item.type === "voice")) {
      return Response.json({ ok: false, description: "wrong file identifier" });
    }
    return Response.json({ ok: true, result: true });
  };
  const record = findCopticRecord("ⲁⲃⲱⲕ");
  kvEnv.USERS.store.set(`voiceid:${record.id}`, { fileId: "BAD" });
  await worker.fetch(updateRequest({ inline_query: { id: "v2", from: { id: 77 }, query: "ⲁⲃⲱⲕ", offset: "" } }), kvEnv);
  const answers = calls.filter((call) => call.url.endsWith("/answerInlineQuery"));
  assert.equal(answers.length, 2);
  assert.ok(answers[1].payload.results.every((item) => item.type === "article"));
});

test("inline: words without a recording become IPA Reader audio results", async () => {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const payload = typeof options.body === "string" ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), payload });
    if (isGeneratedAudio(url)) return fakeOgg();
    if (String(url).includes("translate_tts")) {
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } });
    }
    return Response.json({ ok: true, result: true });
  };
  // A fresh module instance, so the cached "speech is down" state from other tests does not leak in.
  const fresh = (await import(`../src/index.js?speech=${Date.now()}`)).default;
  await fresh.fetch(updateRequest({ inline_query: { id: "a1", from: { id: 77 }, query: "ⲁⲃⲏⲧ", offset: "" } }), env);
  const answer = calls.find((call) => call.url.endsWith("/answerInlineQuery")).payload;
  const audio = answer.results.find((item) => item.type === "audio");
  assert.ok(audio, "expected an audio result");
  assert.match(audio.audio_url, /raw\.githubusercontent\.com\/abr429701-oss\/coptic-dictionary-bot\/audio\/.*\.ogg$/u);
  assert.equal(audio.caption, undefined);
});

test("the /tts endpoint serves generated speech and only for dictionary entries", async () => {
  let speechUrl = "";
  globalThis.fetch = async (url) => {
    speechUrl = String(url);
    return isGeneratedAudio(url)
      ? new Response(new Uint8Array([79, 103, 103, 83, 9, 9, 9, 9]), { headers: { "content-type": "audio/ogg" } })
      : Response.json({ ok: true });
  };
  const index = records.findIndex((record) => String(record.pronunciation || record.english || "").trim());
  const ok = await worker.fetch(new Request(`https://bot.test/tts/${index}.mp3`), env);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "audio/ogg");
  assert.equal((await ok.arrayBuffer()).byteLength, 8);
  assert.match(speechUrl, /raw\.githubusercontent\.com\/abr429701-oss\/coptic-dictionary-bot\/audio\//u);
  const missing = await worker.fetch(new Request("https://bot.test/tts/99999999.mp3"), env);
  assert.equal(missing.status, 404);
});

test("TTS uses the sheet IPA pronunciation for precise Coptic pronunciation", async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return fakeOgg();
  };
  const candidates = records.map((record, index) => ({ record, index })).filter(({ record }) => record.greek && record.pronunciation).slice(0, 2);
  for (const { record, index } of candidates) {
    await worker.fetch(new Request(`https://bot.test/tts/${index}.mp3`), env);
    assert.match(calls.at(-1), /raw\.githubusercontent\.com\/abr429701-oss\/coptic-dictionary-bot\/audio\//u);
  }
});

test("/botinfo (admin) reports inline support, webhook updates and IPA Reader speech", async () => {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const payload = typeof options.body === "string" ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), payload });
    if (String(url).endsWith("/getMe")) return Response.json({ ok: true, result: { username: "Uploade33_bot", supports_inline_queries: true } });
    if (String(url).endsWith("/getWebhookInfo")) return Response.json({ ok: true, result: { allowed_updates: ["message", "inline_query"], pending_update_count: 0 } });
    if (String(url).includes("translate_tts")) return new Response("blocked", { status: 403 });
    return Response.json({ ok: true, result: true });
  };
  const kvEnv = { ...env, USERS: fakeKv() };
  await adminSay(kvEnv, { text: "/botinfo" });
  const text = calls.filter((call) => call.url.endsWith("/sendMessage")).at(-1).payload.text;
  assert.match(text, /Uploade33_bot/u);
  assert.match(text, /inline\): مفعّل/u);
  assert.match(text, /يستقبل inline: نعم/u);
  assert.match(text, /Amazon Polly.*Miguel/u);
});

// ---- search results never send a photo ----
function photoWorld({ photoOk = true } = {}) {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const payload = typeof options.body === "string" ? JSON.parse(options.body) : null;
    calls.push({ url: String(url), payload });
    if (String(url).endsWith("/sendPhoto")) {
      return photoOk
        ? Response.json({ ok: true, result: { photo: [{ file_id: "SMALL" }, { file_id: "PHOTO-FILE-1" }] } })
        : Response.json({ ok: false, description: "wrong file" });
    }
    return Response.json({ ok: true, result: true });
  };
  return calls;
}

test("a word is sent as text and voice, never as a card photo", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = photoWorld();
  await worker.fetch(updateRequest({ message: { text: "ⲁⲃⲱⲕ", chat: { id: 70 } } }), kvEnv);
  const textIndex = calls.findIndex((call) => call.url.endsWith("/sendMessage") && /<b>الكلمة/u.test(call.payload?.text ?? ""));
  const photos = calls.filter((call) => call.url.endsWith("/sendPhoto"));
  assert.ok(textIndex >= 0);
  assert.equal(photos.length, 0);

  const again = photoWorld();
  await worker.fetch(updateRequest({ message: { text: "ⲁⲃⲱⲕ", chat: { id: 70 } } }), kvEnv);
  assert.equal(again.filter((call) => call.url.endsWith("/sendPhoto")).length, 0);
});

test("a word without a card is sent as text only", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const plain = photoWorld();
  await worker.fetch(updateRequest({ message: { text: "ⲁⲃⲱⲕ", chat: { id: 72 } } }), kvEnv);
  assert.ok(!plain.some((call) => call.url.endsWith("/sendPhoto")));
  assert.ok(plain.some((call) => call.url.endsWith("/sendMessage")));
});


// ---- voice caption: "<meaning>. <Coptic word>. <origin>. <gender>." ----
const sonIndex = records.findIndex((record) => bareCoptic(record.coptic) === "ⲥⲟⲛ" && /^أخ/u.test(stripDiacritics(record.meaning ?? "")));

function pickWorld(kvEnv, { speech = true } = {}) {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    url = String(url);
    if (isGeneratedAudio(url)) return fakeOgg();
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    calls.push({ url, payload });
    if (url.includes("translate_tts")) {
      return speech
        ? new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } })
        : new Response("blocked", { status: 403 });
    }
    return Response.json({ ok: true, result: { message_id: 900 } });
  };
  return calls;
}

const pick = (kvEnv, data, chatId = 951) => worker.fetch(updateRequest({
  callback_query: { id: "p1", data, from: { id: chatId }, message: { message_id: 5, chat: { id: chatId }, text: "x" } },
}), kvEnv);

test("voice messages have no caption", async () => {
  assert.ok(sonIndex >= 0);
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = pickWorld(kvEnv);
  await pick(kvEnv, `s|${sonIndex}|1`);
  assert.equal(calls.find((call) => call.url.endsWith("/sendVoice")).payload.caption, undefined);

  calls.length = 0;
  await pick(kvEnv, `s|${sonIndex}|0`);
  assert.equal(calls.find((call) => call.url.endsWith("/sendVoice")).payload.caption, undefined);
});

test("a Coptic search sends a Voice without a caption", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = pickWorld(kvEnv);
  await pick(kvEnv, `s|${sonIndex}`);
  assert.equal(calls.find((call) => call.url.endsWith("/sendVoice")).payload.caption, undefined);
});

test("the recorded voice from the admin also has no caption", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  kvEnv.USERS.store.set(`voiceid:${records[sonIndex].id}`, { fileId: "ADMIN-VOICE" });
  const calls = pickWorld(kvEnv);
  await pick(kvEnv, `s|${sonIndex}|1`);
  const voice = calls.find((call) => call.url.endsWith("/sendVoice")).payload;
  assert.equal(voice.voice, "ADMIN-VOICE");
  assert.equal(voice.caption, undefined);
});

test("voice payload stays free of captions", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const index = records.findIndex((record) => record.coptic && record.meaning && !record.gender && record.origin);
  assert.ok(index >= 0);
  const calls = pickWorld(kvEnv);
  await pick(kvEnv, `s|${index}`);
  assert.equal(calls.find((call) => call.url.endsWith("/sendVoice")).payload.caption, undefined);
});

test("the entry text has no Gregorian or Coptic date lines", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = pickWorld(kvEnv);
  await worker.fetch(updateRequest({ message: { text: "ⲁⲃⲁϫⲓⲛⲓ", chat: { id: 961 }, from: { id: 961 }, date: 1790000000 } }), kvEnv);
  await pick(kvEnv, `s|${sonIndex}|1`, 961);
  const texts = calls.map((call) => String(call.payload?.text ?? call.payload?.caption ?? ""));
  assert.ok(texts.some((text) => text.includes("<b>الكلمة:</b>")));
  for (const text of texts) assert.doesNotMatch(text, /التاريخ الميلادي|التاريخ القبطي/u);
});

test("admin can delete a recorded voice and the word returns to the generated voice", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const record = findCopticRecord("ⲁⲃⲱⲕ");
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (String(url).includes("api.telegram.org")) {
      let payload = {};
      try { payload = JSON.parse(options?.body ?? "{}"); } catch { /* form data */ }
      calls.push({ url: String(url), payload });
      return Response.json({ ok: true, result: {} });
    }
    return new Response("", { status: 404 });
  };
  try {
    // Nothing saved yet: the admin is told the word already uses the generated voice.
    await worker.fetch(updateRequest({ message: { text: `/voice_delete ${record.coptic}`, chat: { id: ADMIN }, from: { id: ADMIN } } }), kvEnv);
    assert.match(calls.at(-1).payload.text, /لا يوجد تسجيل/u);

    kvEnv.USERS.store.set(`voiceid:${record.id}`, { fileId: "my-recording" });
    await worker.fetch(updateRequest({ message: { text: `/voice_delete ${record.coptic}`, chat: { id: ADMIN }, from: { id: ADMIN } } }), kvEnv);
    const ask = calls.at(-1).payload;
    assert.equal(ask.reply_markup.inline_keyboard[0][0].callback_data, `vd|${record.id}`);
    assert.ok(kvEnv.USERS.store.has(`voiceid:${record.id}`), "nothing is deleted before confirming");

    // A non-admin tapping the button changes nothing.
    await worker.fetch(updateRequest({ callback_query: { id: "c0", data: `vd|${record.id}`, from: { id: 555 }, message: { chat: { id: 555 }, message_id: 1 } } }), kvEnv);
    assert.ok(kvEnv.USERS.store.has(`voiceid:${record.id}`));

    // Cancel keeps it, confirm removes it.
    await worker.fetch(updateRequest({ callback_query: { id: "c1", data: "vd|x", from: { id: ADMIN }, message: { chat: { id: ADMIN }, message_id: 2 } } }), kvEnv);
    assert.ok(kvEnv.USERS.store.has(`voiceid:${record.id}`));
    await worker.fetch(updateRequest({ callback_query: { id: "c2", data: `vd|${record.id}`, from: { id: ADMIN }, message: { chat: { id: ADMIN }, message_id: 3 } } }), kvEnv);
    assert.equal(kvEnv.USERS.store.has(`voiceid:${record.id}`), false);
  } finally {
    globalThis.fetch = original;
  }
});

test("recordings are not sent to an archive group", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "/record", chat: { id: ADMIN }, from: { id: ADMIN } } }), kvEnv);
  calls.length = 0;
  await worker.fetch(updateRequest({ message: { voice: { file_id: "direct-voice", duration: 3 }, chat: { id: ADMIN }, from: { id: ADMIN } } }), kvEnv);
  assert.equal(calls.some((call) => call.url.endsWith("/sendVoice")), false);
});

test("Coptic keyboard composer opens, appends letters, backspaces, searches and closes", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "/keyboard", chat: { id: 71 } } }), env);
  const open = calls.find((c) => c.url.endsWith("/sendMessage"))?.payload;
  assert.ok(open, "opening message was sent");
  assert.match(open.text, /لوحة المفاتيح القبطية/u);
  const kb = open.reply_markup.inline_keyboard;
  assert.ok(kb.length >= 5, "keyboard has letter rows");
  const letterButton = kb.flat().find((b) => b.callback_data === "kb|ⲁ");
  assert.ok(letterButton, "ⲁ button exists");
  assert.ok(kb.flat().some((b) => b.callback_data === "kb|go"), "search button exists");
  assert.ok(kb.flat().some((b) => b.callback_data === "kb|bs"), "backspace button exists");

  // Tap ⲁ
  calls.length = 0;
  await worker.fetch(updateRequest({ callback_query: { id: "k1", data: "kb|ⲁ", message: { message_id: 5, chat: { id: 71 }, text: open.text } } }), env);
  const afterA = calls.find((c) => c.url.endsWith("/editMessageText"))?.payload;
  assert.ok(afterA, "letter tap edits the message");
  assert.match(afterA.text, /الكلمة: ⲁ\s*$/mu);
  assert.ok(afterA.reply_markup.inline_keyboard.length >= 5, "keyboard stays open after a tap");

  // Tap ⲛ -> ⲁⲛ
  calls.length = 0;
  await worker.fetch(updateRequest({ callback_query: { id: "k2", data: "kb|ⲛ", message: { message_id: 5, chat: { id: 71 }, text: afterA.text } } }), env);
  const afterN = calls.find((c) => c.url.endsWith("/editMessageText"))?.payload;
  assert.match(afterN.text, /الكلمة: ⲁⲛ\s*$/mu);

  // Backspace -> ⲁ
  calls.length = 0;
  await worker.fetch(updateRequest({ callback_query: { id: "k3", data: "kb|bs", message: { message_id: 5, chat: { id: 71 }, text: afterN.text } } }), env);
  const afterBs = calls.find((c) => c.url.endsWith("/editMessageText"))?.payload;
  assert.match(afterBs.text, /الكلمة: ⲁ\s*$/mu);

  // Clear -> empty placeholder
  calls.length = 0;
  await worker.fetch(updateRequest({ callback_query: { id: "k3b", data: "kb|cl", message: { message_id: 5, chat: { id: 71 }, text: afterBs.text } } }), env);
  const afterCl = calls.find((c) => c.url.endsWith("/editMessageText"))?.payload;
  assert.match(afterCl.text, /الكلمة: —\s*$/mu);

  // Search with an empty word is a no-op (no edit, no search)
  calls.length = 0;
  await worker.fetch(updateRequest({ callback_query: { id: "k3c", data: "kb|go", message: { message_id: 5, chat: { id: 71 }, text: afterCl.text } } }), env);
  assert.equal(calls.some((c) => c.url.endsWith("/editMessageText")), false, "empty search does nothing");

  // Compose ⲁⲛ again then search -> triggers a real search sendMessage
  calls.length = 0;
  await worker.fetch(updateRequest({ callback_query: { id: "k4", data: "kb|go", message: { message_id: 5, chat: { id: 71 }, text: afterN.text } } }), env);
  const edit = calls.find((c) => c.url.endsWith("/editMessageText"))?.payload;
  assert.match(edit.text, /جارٍ البحث/u);
  const result = calls.find((c) => c.url.endsWith("/sendMessage"))?.payload;
  assert.ok(result, "search results message was sent");

  // Close removes the keyboard
  calls.length = 0;
  await worker.fetch(updateRequest({ callback_query: { id: "k5", data: "kb|xx", message: { message_id: 5, chat: { id: 71 }, text: afterN.text } } }), env);
  const closed = calls.find((c) => c.url.endsWith("/editMessageText"))?.payload;
  assert.match(closed.text, /تم إغلاق/u);
});

test("/kbd and /k aliases open the Coptic keyboard composer", async () => {
  for (const command of ["/kbd", "/k"]) {
    const calls = [];
    fakeTelegramApi(calls);
    await worker.fetch(updateRequest({ message: { text: command, chat: { id: 72 } } }), env);
    const open = calls.find((c) => c.url.endsWith("/sendMessage"))?.payload;
    assert.ok(open, `${command} opens the keyboard`);
    assert.match(open.text, /لوحة المفاتيح القبطية/u);
    assert.ok(open.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "kb|ⲁ"));
  }
});

// ---- Atomic delivery: text + voice in ONE message ----
test("VOICE_CAPTION on: the result text and the voice go out as a single message", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const kvEnv = { ...env, VOICE_CAPTION: "on", USERS: fakeKv() };
  const target = records.find((item) => String(item.coptic ?? "").includes("ⲁⲃⲏⲧ"));
  kvEnv.USERS.store.set(`voiceid:${target.id}`, { fileId: "atomic-file-id" });
  // Existing user: the word voice is what this test measures — a brand-new
  // user would get the welcome how-to voice first (test/welcome-voice.test.js).
  kvEnv.USERS.store.set("user:4242", { name: "user 4242" });
  await worker.fetch(updateRequest({ message: { text: "ⲁⲃⲏⲧ", chat: { id: 4242 }, from: { id: 4242 } } }), kvEnv);
  const voice = calls.find((call) => call.url.endsWith("/sendVoice"));
  assert.ok(voice, "the voice must be sent");
  // Either a remembered file_id or freshly uploaded bytes are acceptable; what matters is that the
  // result text rides on the voice caption and no second message carries it.
  assert.ok(voice.payload.voice, "the voice must carry a file_id or audio bytes");
  assert.match(String(voice.payload.caption ?? ""), /الكلمة/u, "the result text must ride on the voice caption");
  const separateTexts = calls.filter((call) => call.url.endsWith("/sendMessage") && /الكلمة/u.test(String(call.payload?.text ?? "")));
  assert.equal(separateTexts.length, 0, "the result text must not be sent as its own message");
});

// Regression for the reported bug: ⲫⲱⲥ (id 9251) has prebuilt audio, yet the
// bot stayed silent when the remembered Telegram file_id went stale (older voice build).
// The stale id must be discarded and the voice rebuilt from source bytes — never dropped silently.
test("ⲫⲱⲥ regression: a stale cached file_id must not silence the voice", async () => {
  resetAudioCaches();
  const target = records.find((record) => String(record.id) === "9251") ?? findCopticRecord("ⲫⲱⲥ");
  assert.ok(target, "the dictionary must contain ⲫⲱⲥ");
  const calls = [];
  fakeTelegramApi(calls);
  const kvEnv = { ...env, USERS: fakeKv() };
  kvEnv.USERS.store.set(`ttsid:${NEURAL_VOICE_VERSION}:9251:${audioVersion("9251")}`, { fileId: "stale-file-id" });
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url);
    // Telegram rejects the remembered file_id exactly the way it does after a voice rebuild.
    if (u.endsWith("/sendVoice") && !(options.body instanceof FormData)) {
      return Response.json({ ok: false, error_code: 400, description: "Bad Request: wrong file identifier specified" });
    }
    return original(url, options);
  };
  try {
    await worker.fetch(updateRequest({ message: { text: "ⲫⲱⲥ", chat: { id: 4242 }, from: { id: 4242 } } }), kvEnv);
    const byteSend = calls.find((call) => call.url.endsWith("/sendVoice") && call.options.body instanceof FormData);
    assert.ok(byteSend, "after the stale file_id was rejected, the voice must be rebuilt from source bytes and sent");
  } finally { globalThis.fetch = original; }
});

// ---- الميزات الجديدة (src/features.js) — كلها من بيانات القاموس المرفقة الحقيقية ----
test("features: copticdate computes a real anchored date", async () => {
  const { copticDateNow, copticDateParts } = await import("../src/features.js");
  // anchor sanity: 11 September 2026 is 1 Tout 1743
  assert.deepEqual(copticDateParts(Date.UTC(2026, 8, 11)), { year: 1743, month: 1, day: 1 });
  assert.match(copticDateNow(new Date()), /التاريخ القبطي/u);
});

test("features: alphabet uses real letter names from the dictionary", async () => {
  const { alphabetText } = await import("../src/features.js");
  const text = alphabetText();
  assert.match(text, /الحروف القبطية/u);
  assert.match(text, /ⲁ/u, "the alphabet must include alef with its sheet-derived name");
});

test("features: letterstats, origins and wordcount produce real counts", async () => {
  const { letterStatsText, originsText, wordCountText } = await import("../src/features.js");
  assert.match(letterStatsText(), /توزيع/u);
  assert.match(originsText(), /أصول/u);
  const wc = wordCountText();
  assert.match(wc, /17,2\d\d|17,3\d\d|16,\d{3}/u, "wordcount must show the real bundled record count");
  assert.match(wc, /مدخل له ملف صوت/u);
});

test("features: longest, startsWith, similar, translate, vocab", async () => {
  const { longestText, startsWithText, similarText, translateText, vocabText } = await import("../src/features.js");
  assert.match(longestText(), /أطول/u);
  assert.match(startsWithText("ⲫ"), /كلمة تبدأ/u);
  assert.match(startsWithText(""), /الاستخدام/u);
  assert.match(similarText("ⲫⲱⲥ"), /شقيقة|لم أجد/u);
  assert.match(translateText("ⲫⲱⲥ"), /ⲫⲱⲥ/u);
  assert.match(translateText("zzzz-nothing"), /لم أجد/u);
  assert.match(vocabText(), /حزمة مفردات/u);
});

test("features: guess game full round on real dictionary data", async () => {
  const { startGuess, handleGuessReply } = await import("../src/features.js");
  const question = startGuess(777);
  assert.match(question, /خمّن/u);
  // a wrong answer identifies the real answer without leaking it beforehand
  const wrong = handleGuessReply(777, "ⲍⲍⲍⲍ");
  assert.match(wrong, /الكلمة الصحيحة/u);
  const round2 = startGuess(888);
  assert.match(round2, /خمّن/u);
});

test("bot commands: /copticdate, /alphabet, /wordcount, /vocab, /guess answer via the worker", async () => {
  resetAudioCaches();
  const kvEnv = { ...env, USERS: fakeKv() };
  for (const command of ["/copticdate", "/alphabet", "/wordcount", "/vocab", "/guess"]) {
    const calls = [];
    fakeTelegramApi(calls);
    await worker.fetch(updateRequest({ message: { text: command, chat: { id: 4242 }, from: { id: 4242 } } }), kvEnv);
    const sent = calls.find((call) => call.url.endsWith("/sendMessage") && !/انضم مستخدم|الملخص الأسبوعي/u.test(String(call.payload?.text ?? "")));
    assert.ok(sent, `${command} must send a reply`);
  }
});

test("bot commands: /translate, /similar, /startswith, /longest, /origins, /letterstats answer via the worker", async () => {
  resetAudioCaches();
  const kvEnv = { ...env, USERS: fakeKv() };
  for (const command of ["/translate ⲫⲱⲥ", "/similar ⲫⲱⲥ", "/startswith ⲫ", "/longest", "/origins", "/letterstats"]) {
    const calls = [];
    fakeTelegramApi(calls);
    await worker.fetch(updateRequest({ message: { text: command, chat: { id: 4242 }, from: { id: 4242 } } }), kvEnv);
    const sent = calls.find((call) => call.url.endsWith("/sendMessage") && !/انضم مستخدم|الملخص الأسبوعي/u.test(String(call.payload?.text ?? "")));
    assert.ok(sent, `${command} must send a reply`);
  }
});

test("bot: plain search still works after the features block (no regression)", async () => {
  resetAudioCaches();
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  // Fresh user id on purpose: the rate-limit buckets are module-level and
  // shared across this file, and user 4242's 30-message window is already
  // exhausted by the tests above — a plain search from 4242 would be
  // rate-limited here and the voice would never be sent.
  await worker.fetch(updateRequest({ message: { text: "ⲫⲱⲥ", chat: { id: 4243 }, from: { id: 4243 } } }), kvEnv);
  assert.ok(calls.some((call) => call.url.endsWith("/sendVoice")), "plain ⲫⲱⲥ search must still send the voice");
  assert.ok(calls.some((call) => call.url.endsWith("/sendMessage")), "plain ⲫⲱⲥ search must still send the text");
});

test("claimTick grants a send claim once until it expires (G7)", async () => {
  const kv = fakeKv();
  const claim = async (key) => {
    const res = await kv.object.fetch(new Request("http://do/", {
      method: "POST",
      body: JSON.stringify({ op: "claimTick", key, value: { ttlMs: 45000 } }),
    }));
    return res.json();
  };
  assert.equal((await claim("campaign:123")).claimed, true, "first claim wins");
  assert.equal((await claim("campaign:123")).claimed, false, "second claim for the same send loses");
  assert.equal((await claim("event:EVT-2")).claimed, true, "a different send claims independently");
});

test("adminStats counts users, voices and pending uploads from one voice scan (G7)", async () => {
  const kv = fakeKv();
  kv.store.set("user:1", { blocked: false });
  kv.store.set("user:2", { blocked: true });
  kv.store.set("voiceid:10", { fileId: "a", drive: { url: "https://drive.example/1" } });
  kv.store.set("voiceid:11", { fileId: "b" });
  kv.store.set("voiceid:12", { fileId: "c" });
  const res = await kv.object.fetch(new Request("http://do/", {
    method: "POST",
    body: JSON.stringify({ op: "adminStats" }),
  }));
  const stats = await res.json();
  assert.equal(stats.users, 2);
  assert.equal(stats.voices, 3);
  assert.equal(stats.pendingUploads, 2);
  assert.equal(stats.blocked, 1);
});
