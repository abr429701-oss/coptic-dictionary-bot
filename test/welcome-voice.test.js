import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { UserStore, resetVoiceFileIdCache, resetWelcomeVoiceCache, resetHowtoVideoCache, WELCOME_VOICE_URL, HOWTO_VIDEO_URL } from "../src/index.js";
import { resetAudioCaches } from "../src/neural-voice.js";

// Welcome how-to voice note + how-to video (10 Dec 2026 voice, 11 Dec 2026
// video): a brand-new user's very first message gets the voice FIRST,
// then the video, then the normal flow — and never again.
//
// - (a) new user, first message plain text -> voice, then video, then the word's voice.
// - (b) second message -> no voice or video again (name completes, welcome photo).
// - (c) new user, first message /start -> voice, then video, then the name prompt.
// - (d) pre-existing user (named, or unnamed with a record) -> no voice or video.
// - (e) a failed video send still leads to the name prompt (never stranded).

test.beforeEach(() => { resetAudioCaches(); resetVoiceFileIdCache(); resetWelcomeVoiceCache(); resetHowtoVideoCache(); });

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
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret, ASSETS: fakeAssets, VOICE_CAPTION: "on" };
const fakeOgg = () => new Response(new Uint8Array([79, 103, 103, 83, 1, 2, 3]), { headers: { "content-type": "audio/ogg" } });
const isGeneratedAudio = (url) => String(url).includes("raw.githubusercontent.com/abr429701-oss/coptic-dictionary-bot/audio/");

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
  await worker.fetch(updateRequest({ message: { text, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Test" } } }), envWithKv);
  return calls;
}

const FIRST_TIME_TEXT = "مرحبًا بك! يبدو أنك تستخدم البوت لأول مرة، الرجاء إدخال اسمك بدون رموز للبدء في استخدام القاموس القبطي الناطق.";
const welcomeVoices = (calls) => calls.filter((call) => call.url.endsWith("/sendVoice") && call.payload?.voice === WELCOME_VOICE_URL);
const voiceIndex = (calls) => calls.findIndex((call) => call.url.endsWith("/sendVoice") && call.payload?.voice === WELCOME_VOICE_URL);
const howtoVideos = (calls) => calls.filter((call) => call.url.endsWith("/sendVideo") && call.payload?.video === HOWTO_VIDEO_URL);
const videoIndex = (calls) => calls.findIndex((call) => call.url.endsWith("/sendVideo") && call.payload?.video === HOWTO_VIDEO_URL);

test("welcome voice (a): new user first message (plain text) gets the voice before the word voice", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = await say(kvEnv, 31001, "ⲫⲱⲥ");
  assert.equal(welcomeVoices(calls).length, 1, "exactly one welcome voice on the first message");
  assert.equal(howtoVideos(calls).length, 1, "exactly one how-to video on the first message");
  const wordVoices = calls.filter((call) => call.url.endsWith("/sendVoice") && call.payload?.voice !== WELCOME_VOICE_URL);
  assert.ok(wordVoices.length >= 1, "the word search still sends its own voice");
  assert.ok(voiceIndex(calls) < videoIndex(calls), "the welcome voice comes before the how-to video");
  assert.ok(videoIndex(calls) < calls.indexOf(wordVoices[0]), "the how-to video comes before the word voice");
  assert.equal(kvEnv.USERS.store.get("user:31001")?.welcomeVoiceSent, true, "the voice is recorded on the user record");
});

test("welcome voice (b): second message gets no voice again; the name completes and the welcome photo follows", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const first = await say(kvEnv, 31002, "/start");
  assert.equal(welcomeVoices(first).length, 1, "the first message (/start) gets the voice");
  assert.equal(howtoVideos(first).length, 1, "the first message (/start) gets the video");
  const second = await say(kvEnv, 31002, "مينا");
  assert.equal(welcomeVoices(second).length, 0, "the second message gets no welcome voice");
  assert.equal(howtoVideos(second).length, 0, "the second message gets no how-to video");
  assert.ok(second.some((call) => call.url.endsWith("/sendPhoto")), "the name completion still sends the welcome photo");
  assert.equal(kvEnv.USERS.store.get("user:31002")?.welcomeVoiceSent, true, "the flag survives the name-completion save");
  assert.equal(kvEnv.USERS.store.get("user:31002")?.name, "مينا", "the name is still registered");
});

test("welcome voice (c): new user first message /start gets the voice before the name prompt", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = await say(kvEnv, 31003, "/start");
  assert.equal(welcomeVoices(calls).length, 1, "exactly one welcome voice on the first /start");
  assert.equal(howtoVideos(calls).length, 1, "exactly one how-to video on the first /start");
  const askIndex = calls.findIndex((call) => call.url.endsWith("/sendMessage") && call.payload?.text === FIRST_TIME_TEXT);
  assert.ok(askIndex >= 0, "the name prompt still follows");
  assert.ok(voiceIndex(calls) < videoIndex(calls), "the welcome voice comes before the how-to video");
  assert.ok(videoIndex(calls) < askIndex, "the how-to video comes before the name prompt");
});

test("welcome voice (d): pre-existing users never get the voice", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  // Named returning user: /start greets with the welcome photo, no voice.
  kvEnv.USERS.store.set("user:31004", { name: "بيشوي مجدي فرج", firstSeen: new Date().toISOString(), registeredAt: new Date().toISOString() });
  const returning = await say(kvEnv, 31004, "/start");
  assert.equal(welcomeVoices(returning).length, 0, "a returning named user gets no welcome voice");
  assert.equal(howtoVideos(returning).length, 0, "a returning named user gets no how-to video");
  assert.ok(returning.some((call) => call.url.endsWith("/sendPhoto")), "the returning user still gets the welcome photo");
  // Unnamed user with a record (registered before, never finished the name
  // gate): also no voice — only a record created by THIS message counts.
  kvEnv.USERS.store.set("user:31005", { firstSeen: new Date().toISOString(), awaitingName: true });
  const unnamed = await say(kvEnv, 31005, "مينا");
  assert.equal(welcomeVoices(unnamed).length, 0, "a pre-existing unnamed user gets no welcome voice");
  assert.equal(howtoVideos(unnamed).length, 0, "a pre-existing unnamed user gets no how-to video");
  assert.equal(kvEnv.USERS.store.get("user:31005")?.welcomeVoiceSent, undefined, "no flag is written for a pre-existing user");
});

test("welcome video (e): a failed video send still leads to the name prompt", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    calls.push({ url: String(url), options, payload });
    if (String(url).endsWith("/sendVideo")) return Response.json({ ok: false, error_code: 400, description: "Bad Request: failed to get HTTP URL content" });
    return Response.json({ ok: true, result: { message_id: 900 } });
  };
  await worker.fetch(updateRequest({ message: { text: "/start", chat: { id: 31006, type: "private" }, from: { id: 31006, first_name: "Test" } } }), kvEnv);
  assert.equal(welcomeVoices(calls).length, 1, "the voice is still sent");
  assert.equal(howtoVideos(calls).length, 1, "the video is still attempted once");
  const askIndex = calls.findIndex((call) => call.url.endsWith("/sendMessage") && call.payload?.text === FIRST_TIME_TEXT);
  assert.ok(askIndex >= 0, "the name prompt still follows a failed video send");
  assert.ok(videoIndex(calls) < askIndex, "the failed video attempt still precedes the name prompt");
  assert.equal(kvEnv.USERS.store.get("user:31006")?.welcomeVoiceSent, true, "the flag is still written so the flow is not retried");
});
