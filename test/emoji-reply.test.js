import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { UserStore } from "../src/index.js";
import { matchFaq } from "../src/faq.js";
import {
  EMOJI_COPTIC_MAP,
  EMOJI_FALLBACK_TEXT,
  parseEmojiOnly,
  normalizeEmoji,
  resolveEmojiWord,
  emojiFallbackReply,
} from "../src/emoji-reply.js";
import records from "../data/dictionary.json" with { type: "json" };

// Emoji-only reply (Telegram only, 4 Dec 2026, user order): a message
// consisting ONLY of emoji(s) gets the Coptic word for that emoji as the
// bot's normal word card (option 1); an unmapped emoji gets the emoji
// mirrored + the guide line (option 2). The map is copied verbatim from
// ~/workspace/emoji-coptic-map.json (45 emoji keys -> 30 distinct Coptic
// words, verified 2026-12-04 against dictionary.json).

const stripDiacritics = (s) => String(s ?? "").replace(/[\u0300-\u036f\u064b-\u065f\u0670\u06d6-\u06ed]/gu, "");
const bareCoptic = (value) => stripDiacritics(value).replaceAll("`", "").replace(/\s*\([^)]*\)\s*/gu, " ").replace(/\s+/gu, " ").trim();
const splitMeaning = (value) => String(value ?? "").split(/\s*[،,]\s*/u).map((part) => part.trim()).filter(Boolean);

test("emoji map: 45 keys, 30 distinct Coptic words, every entry resolves to its verified word", () => {
  assert.equal(Object.keys(EMOJI_COPTIC_MAP).length, 45);
  assert.equal(new Set(Object.values(EMOJI_COPTIC_MAP).map((entry) => entry.coptic)).size, 30);
  for (const [emoji, entry] of Object.entries(EMOJI_COPTIC_MAP)) {
    const resolved = resolveEmojiWord(emoji);
    assert.ok(resolved, `${emoji} must resolve to a word`);
    assert.equal(resolved.coptic, entry.coptic, `${emoji} Coptic spelling`);
    assert.equal(bareCoptic(resolved.record.coptic), bareCoptic(entry.coptic), `${emoji} record headword`);
    // The shown meaning part (diacritic-insensitive) carries the mapped keyword.
    const shown = splitMeaning(resolved.record.meaning)[resolved.part] ?? "";
    assert.ok(
      stripDiacritics(shown).includes(stripDiacritics(entry.meaning_must_contain)),
      `${emoji} shown part «${shown}» must contain «${entry.meaning_must_contain}»`,
    );
    // The resolved record is the FIRST file-order record for that spelling
    // whose meaning carries the keyword (homograph-safe, never by id alone).
    const target = bareCoptic(entry.coptic);
    const keyword = stripDiacritics(entry.meaning_must_contain);
    const firstKeywordRow = records.findIndex((record) =>
      bareCoptic(record.coptic) === target &&
      splitMeaning(record.meaning).some((part) => stripDiacritics(part).includes(keyword)));
    assert.equal(resolved.index, firstKeywordRow, `${emoji} must be the first keyword record`);
  }
});

test("homograph spot checks: the keyword record (not the first spelling record) is shown", () => {
  // 😊 ⲉⲣⲟⲩⲟⲧ: the verb record comes first in file order, but it has no
  // «فرح» — the noun (id 26519) part 2 is the mapped sense.
  const happy = resolveEmojiWord("😊");
  assert.equal(happy.record.id, 26519);
  assert.equal(happy.part, 2);
  assert.ok(stripDiacritics(splitMeaning(happy.record.meaning)[2]).includes("فرح"));
  // 😂 ⲥⲱⲃⲓ: the verb (id 8371, «ضَحِكَ») is first in file order and carries the keyword.
  const laugh = resolveEmojiWord("😂");
  assert.equal(laugh.record.id, 8371);
  assert.equal(laugh.part, 0);
  // 🌊 ⲓⲟⲙ: id 27063 is duplicated (sea + winepress); the sea sense is first.
  const sea = resolveEmojiWord("🌊");
  assert.equal(sea.record.id, 27063);
  assert.ok(stripDiacritics(splitMeaning(sea.record.meaning)[sea.part]).includes("بحر"));
  // Meaning parts past the first: 🌸 part 1 («زهرة»), 🏠 part 3 («بيت»),
  // 😴 part 4 («نوم»), 🎵 part 2 («ترنيمة»).
  assert.equal(resolveEmojiWord("🌸").part, 1);
  assert.equal(resolveEmojiWord("🏠").part, 3);
  assert.equal(resolveEmojiWord("😴").part, 4);
  assert.equal(resolveEmojiWord("🎵").part, 2);
});

test("normalization: VS16 and skin tones are stripped before lookup", () => {
  assert.equal(normalizeEmoji("❤️"), "❤");
  assert.equal(normalizeEmoji("👍🏽"), "👍");
  assert.equal(normalizeEmoji("✝️"), "✝");
  assert.equal(normalizeEmoji("🕊️"), "🕊");
  assert.equal(normalizeEmoji("☀️"), "☀");
  assert.equal(normalizeEmoji("🕯️"), "🕯");
  assert.equal(resolveEmojiWord("❤️")?.coptic, "ⲁⲅⲁⲡⲏ");
  assert.equal(resolveEmojiWord("👍🏽")?.coptic, "ⲛⲁⲛⲉ");
  assert.equal(resolveEmojiWord("✝️")?.coptic, "ⲥⲧⲁⲩⲣⲟⲥ");
  assert.equal(resolveEmojiWord("🕊️")?.coptic, "ϭⲣⲟⲙⲡⲓ");
  assert.equal(resolveEmojiWord("☀️")?.coptic, "ⲣⲏ");
  assert.equal(resolveEmojiWord("🕯️")?.coptic, "ⲗⲁⲙⲡⲁⲥ");
});

test("emoji-only detection: one, repeated, several different, whitespace-padded", () => {
  assert.deepEqual(parseEmojiOnly("😂"), { emoji: "😂", normalized: "😂" });
  assert.deepEqual(parseEmojiOnly("😂😂😂"), { emoji: "😂", normalized: "😂" });
  assert.deepEqual(parseEmojiOnly("  ❤️  "), { emoji: "❤️", normalized: "❤" });
  // Several DIFFERENT emojis: the first one wins.
  assert.equal(parseEmojiOnly("❤️🙏").emoji, "❤️");
  assert.equal(resolveEmojiWord(parseEmojiOnly("❤️🙏").normalized)?.coptic, "ⲁⲅⲁⲡⲏ");
  assert.equal(parseEmojiOnly("🙏❤️").emoji, "🙏");
  assert.equal(resolveEmojiWord(parseEmojiOnly("🙏❤️").normalized)?.coptic, "ⲡⲣⲟⲥⲉⲩⲭⲏ");
  // Emoji + text is NOT emoji-only — it falls through to normal search.
  assert.equal(parseEmojiOnly("سلام ❤️"), null);
  assert.equal(parseEmojiOnly("❤️ سلام"), null);
  assert.equal(parseEmojiOnly("hello 😂"), null);
  assert.equal(parseEmojiOnly("سلام"), null);
  assert.equal(parseEmojiOnly("123"), null);
  assert.equal(parseEmojiOnly(""), null);
  assert.equal(parseEmojiOnly("   "), null);
  assert.equal(parseEmojiOnly("/start"), null);
});

test("unmapped emoji and ZWJ sequences: emoji-only, no word, option-2 fallback", () => {
  assert.equal(EMOJI_FALLBACK_TEXT, "اكتبلي كلمة وأنا أجيبلك معناها ونطقها");
  for (const emoji of ["🤔", "🚀", "🎄", "🙌", "👏", "💪", "🍇", "🌿"]) {
    assert.ok(parseEmojiOnly(emoji), `${emoji} is emoji-only`);
    assert.equal(resolveEmojiWord(emoji), null, `${emoji} has no mapped word`);
    assert.equal(emojiFallbackReply(emoji), `${emoji} اكتبلي كلمة وأنا أجيبلك معناها ونطقها`);
  }
  // ZWJ sequences are NOT single emojis -> option-2 fallback.
  for (const emoji of ["❤️‍🔥", "👨‍👩‍👧"]) {
    assert.ok(parseEmojiOnly(emoji), `${emoji} is emoji-only`);
    assert.equal(resolveEmojiWord(emoji), null, `${emoji} has no mapped word`);
    assert.equal(emojiFallbackReply(emoji), `${emoji} اكتبلي كلمة وأنا أجيبلك معناها ونطقها`);
  }
});

test("FAQ matcher returns null for emoji-only messages", () => {
  for (const text of ["😂", "❤️", "🤔", "😂😂😂", "❤️🙏"]) {
    assert.equal(matchFaq(text), null, `no FAQ intent for «${text}»`);
  }
});

// ---- end-to-end through the worker (same harness as test/worker.test.js) ----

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
const fakeOgg = () => new Response(new Uint8Array([79, 103, 103, 83, 1, 2, 3]), { headers: { "content-type": "audio/ogg" } });
const isGeneratedAudio = (url) => String(url).includes("raw.githubusercontent.com/abr429701-oss/coptic-dictionary-bot/audio/");

function fakeTelegramApi(calls) {
  globalThis.fetch = async (url, options = {}) => {
    if (isGeneratedAudio(url)) return fakeOgg();
    if (String(url).includes("translate_tts")) {
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } });
    }
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    calls.push({ url: String(url), options, payload });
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

const sentTexts = (calls) => calls
  .filter((call) => call.url.endsWith("/sendMessage"))
  .map((call) => call.payload.text);

test("worker: a mapped emoji returns the word card with voice", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const response = await worker.fetch(updateRequest({ message: { text: "😂", chat: { id: 61 }, from: { id: 61 } } }), env);
  assert.equal(response.status, 200);
  const texts = sentTexts(calls);
  assert.ok(texts.length > 0, "a reply was sent");
  assert.ok(texts.some((text) => text.includes("ⲥⲱⲃⲓ")), "word card shows the Coptic spelling ⲥⲱⲃⲓ");
  assert.ok(texts.some((text) => stripDiacritics(text).includes("ضحك")), "word card shows the mapped meaning (ضحك)");
  assert.ok(calls.some((call) => call.url.endsWith("/sendVoice")), "word card carries the pronunciation voice");
  assert.ok(!texts.some((text) => text.includes(EMOJI_FALLBACK_TEXT)), "no fallback text for a mapped emoji");
});

test("worker: a mapped emoji with VS16 / skin tone returns the same word card", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "❤️", chat: { id: 62 }, from: { id: 62 } } }), env);
  const texts = sentTexts(calls);
  assert.ok(texts.some((text) => text.includes("ⲁⲅⲁⲡⲏ")), "❤️ shows ⲁⲅⲁⲡⲏ");
  assert.ok(texts.some((text) => stripDiacritics(text).includes("محبة")), "❤️ shows the mapped meaning (محبة)");
});

test("worker: an unmapped emoji gets the option-2 fallback, verbatim", async () => {
  for (const [userId, emoji] of [[63, "🤔"], [64, "🚀"], [65, "🎄"], [66, "❤️‍🔥"]]) {
    const calls = [];
    fakeTelegramApi(calls);
    await worker.fetch(updateRequest({ message: { text: emoji, chat: { id: userId }, from: { id: userId } } }), env);
    const texts = sentTexts(calls);
    assert.ok(texts.includes(`${emoji} ${EMOJI_FALLBACK_TEXT}`), `«${emoji}» gets the verbatim fallback`);
    assert.ok(!calls.some((call) => call.url.endsWith("/sendVoice")), `no voice for unmapped «${emoji}»`);
  }
});

test("worker: emoji + text falls through to normal search, not the emoji reply", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(updateRequest({ message: { text: "سلام ❤️", chat: { id: 67 }, from: { id: 67 } } }), env);
  const texts = sentTexts(calls);
  assert.ok(texts.length > 0, "a reply was sent");
  assert.ok(!texts.some((text) => text.includes(EMOJI_FALLBACK_TEXT)), "no emoji fallback for emoji + text");
  assert.ok(!texts.some((text) => text.startsWith("<b>الكلمة:</b> ⲁⲅⲁⲡⲏ")), "no ⲁⲅⲁⲡⲏ word card for emoji + text");
});

test("worker: a new user sending an emoji first is still name-gated", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  // /start asks for the name first (FIRST_TIME_TEXT).
  let calls = await say(kvEnv, 68, "/start");
  assert.equal(
    sentTexts(calls).find((text) => text.includes("لأول مرة")),
    "مرحبًا بك! يبدو أنك تستخدم البوت لأول مرة، الرجاء إدخال اسمك بدون رموز للبدء في استخدام القاموس القبطي الناطق.",
  );
  // The emoji is treated as a name attempt, not a word: the name retry,
  // and no word card for ⲥⲱⲃⲓ.
  calls = await say(kvEnv, 68, "😂");
  const texts = sentTexts(calls);
  assert.ok(texts.some((text) => text.includes("الرجاء إدخال اسمك صحيحاً بالحروف فقط بدون رموز ولا أرقام.")), "emoji while awaiting a name gets the name retry");
  assert.ok(!texts.some((text) => text.includes("ⲥⲱⲃⲓ")), "no word card while the name gate is open");
  assert.ok(!texts.some((text) => text.includes(EMOJI_FALLBACK_TEXT)), "no emoji fallback while the name gate is open");
});
