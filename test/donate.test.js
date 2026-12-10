import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { UserStore } from "../src/index.js";
import { DONATE_TEXT } from "../src/faq.js";

// ---------------------------------------------------------------------------
// /donate usage tracking (2026-12-10, user-approved 15-min digest):
// POST /donate-hit appends one hit to the DO list `donate:hits`
// (capped at the last 1000); GET /donate-hits?since=<unix-ms> returns
// the hits after that timestamp, oldest first, for the digest worker.
// Both endpoints require `Authorization: Bearer <GETCODE_REGISTRY_SECRET>`
// (the same Bearer <redacted> bots already hold). Telegram logs every /donate
// reply in-process, after the reply is sent — a logging failure must
// never break the reply.
// ---------------------------------------------------------------------------

const token = "test-token";
const secret = "test-secret-should-be-long-enough";
const testRoot = fileURLToPath(new URL("..", import.meta.url));
const fakeAssets = {
  fetch: async (url) => {
    const pathname = new URL(url).pathname;
    if (!pathname.startsWith("/search-index/")) return new Response("Not found", { status: 404 });
    try {
      return new Response(readFileSync(resolve(testRoot, "public", pathname.slice(1))), { headers: { "content-type": "application/json" } });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  },
};
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret, ASSETS: fakeAssets, VOICE_CAPTION: "off" };
const USER = 57;
const REGISTRY_SECRET = "donate-test-secret";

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
    idFromName: (name) => name,
    get: () => ({ fetch: (url, options) => object.fetch(new Request(url, options)) }),
  };
}
function donateKvEnv(withSecret = true) {
  return withSecret
    ? { ...env, USERS: fakeKv(), GETCODE_REGISTRY_SECRET: REGISTRY_SECRET }
    : { ...env, USERS: fakeKv() };
}
async function donateFetch(kvEnv, method, path, { secret: authSecret, body, rawBody } = {}) {
  const headers = {};
  if (authSecret) headers.authorization = `Bearer ${authSecret}`;
  if (body !== undefined || rawBody !== undefined) headers["content-type"] = "application/json";
  const res = await worker.fetch(
    new Request(`https://bot.test${path}`, {
      method,
      headers,
      body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
    }),
    kvEnv,
  );
  return { status: res.status, headers: res.headers, json: await res.json().catch(() => null) };
}
function updateRequest(update) {
  return new Request("https://bot.test/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(update),
  });
}
function makeTelegramFetchStub(calls) {
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url);
    if (u.includes("api.telegram.org")) {
      const method = u.split("/").pop();
      let payload = null;
      if (typeof options.body === "string") {
        try { payload = JSON.parse(options.body); } catch { payload = null; }
      }
      calls.push({ method, payload });
      if (method === "sendMessage") return Response.json({ ok: true, result: { message_id: 900 } });
      return Response.json({ ok: true, result: {} });
    }
    return new Response("Not found", { status: 404 });
  };
}
const messageTexts = (calls) => calls.filter((c) => c.method === "sendMessage").map((c) => String(c.payload?.text ?? ""));
const anyMessage = (calls, re) => messageTexts(calls).some((t) => re.test(t));
async function sayMsg(kvEnv, userId, text) {
  const calls = [];
  makeTelegramFetchStub(calls);
  await worker.fetch(updateRequest({ message: { text, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Test" } } }), kvEnv);
  return calls;
}
function seedRegisteredUser(kvEnv, userId = USER) {
  kvEnv.USERS.store.set(`user:${userId}`, {
    name: "أحمد محمد علي",
    getcodeScreenshotName: "أحمد محمد علي",
    getcodeScreenshotCode: "13580245",
    registeredAt: "2026-12-10T00:00:00.000Z",
  });
}
const hit = (platform, event, ts, extra = {}) => ({ platform, event, code: "13580245", name: "أحمد محمد علي", detail: "", ts, ...extra });

test("donate: endpoints reject without a secret configured, and with a wrong secret", async () => {
  const noSecretEnv = donateKvEnv(false);
  const noSecretHit = await donateFetch(noSecretEnv, "POST", "/donate-hit", { secret: REGISTRY_SECRET, body: hit("web", "pageview", 1000) });
  assert.equal(noSecretHit.status, 401, "no secret configured → reject even with a token");
  assert.equal(noSecretHit.json.error, "unauthorized");
  const noSecretHits = await donateFetch(noSecretEnv, "GET", "/donate-hits?since=0", { secret: REGISTRY_SECRET });
  assert.equal(noSecretHits.status, 401, "GET rejects too when no secret is configured");
  const kvEnv = donateKvEnv(true);
  const missing = await donateFetch(kvEnv, "POST", "/donate-hit", { body: hit("web", "pageview", 1000) });
  assert.equal(missing.status, 401, "missing Authorization header → 401");
  const wrong = await donateFetch(kvEnv, "GET", "/donate-hits?since=0", { secret: "wrong-secret" });
  assert.equal(wrong.status, 401, "wrong secret → 401");
  const correct = await donateFetch(kvEnv, "POST", "/donate-hit", { secret: REGISTRY_SECRET, body: hit("web", "pageview", 1000) });
  assert.equal(correct.status, 200, "the exact Bearer <redacted> works");
  assert.deepEqual(correct.json, { ok: true });
});

test("donate: POST appends and GET returns hits oldest first, filtered by since", async () => {
  const kvEnv = donateKvEnv(true);
  const auth = { secret: REGISTRY_SECRET };
  assert.deepEqual((await donateFetch(kvEnv, "GET", "/donate-hits?since=0", auth)).json, { hits: [] }, "no hits yet");
  await donateFetch(kvEnv, "POST", "/donate-hit", { ...auth, body: hit("telegram", "donate_command", 1000) });
  await donateFetch(kvEnv, "POST", "/donate-hit", { ...auth, body: hit("web", "pageview", 2000) });
  await donateFetch(kvEnv, "POST", "/donate-hit", { ...auth, body: hit("web", "instapay_click", 3000, { detail: "instapay" }) });
  const all = await donateFetch(kvEnv, "GET", "/donate-hits?since=0", auth);
  assert.equal(all.status, 200);
  assert.equal(all.json.hits.length, 3, "all three hits are stored");
  assert.deepEqual(all.json.hits.map((h) => h.ts), [1000, 2000, 3000], "oldest first");
  assert.equal(all.json.hits[2].detail, "instapay");
  const afterFirst = await donateFetch(kvEnv, "GET", "/donate-hits?since=1000", auth);
  assert.deepEqual(afterFirst.json.hits.map((h) => h.ts), [2000, 3000], "since is exclusive: ts > since");
  const afterLast = await donateFetch(kvEnv, "GET", "/donate-hits?since=3000", auth);
  assert.deepEqual(afterLast.json.hits, [], "nothing after the last hit");
  const noSince = await donateFetch(kvEnv, "GET", "/donate-hits", auth);
  assert.equal(noSince.json.hits.length, 3, "a missing since returns everything");
});

test("donate: POST stamps ts when absent and validates its input", async () => {
  const kvEnv = donateKvEnv(true);
  const auth = { secret: REGISTRY_SECRET };
  const before = Date.now();
  const stamped = await donateFetch(kvEnv, "POST", "/donate-hit", { ...auth, body: { platform: "messenger", event: "copy_click" } });
  assert.equal(stamped.status, 200, "code/name/detail/ts are all optional");
  const stored = (await donateFetch(kvEnv, "GET", "/donate-hits?since=0", auth)).json.hits;
  assert.equal(stored.length, 1);
  assert.ok(stored[0].ts >= before && stored[0].ts <= Date.now(), "the server stamped a current ts");
  assert.equal(stored[0].code, "", "a missing code stores empty");
  assert.equal((await donateFetch(kvEnv, "POST", "/donate-hit", { ...auth, body: hit("sms", "pageview", 1000) })).status, 400, "an unknown platform → 400");
  assert.equal((await donateFetch(kvEnv, "POST", "/donate-hit", { ...auth, body: hit("web", "buy_now", 1000) })).status, 400, "an unknown event → 400");
  assert.equal((await donateFetch(kvEnv, "POST", "/donate-hit", { ...auth, body: { event: "pageview" } })).status, 400, "a missing platform → 400");
  assert.equal((await donateFetch(kvEnv, "POST", "/donate-hit", { ...auth, rawBody: "{not json" })).status, 400, "malformed JSON → 400");
  assert.equal((await donateFetch(kvEnv, "PUT", "/donate-hit", { ...auth, body: hit("web", "pageview", 1000) })).status, 405, "an unsupported method on /donate-hit → 405");
  assert.equal((await donateFetch(kvEnv, "POST", "/donate-hits?since=0", auth)).status, 405, "POST on /donate-hits → 405");
  assert.equal((await donateFetch(kvEnv, "GET", "/donate-hits?since=0", auth)).json.hits.length, 1, "rejected bodies stored nothing");
});

test("donate: POST sends CORS * and answers an OPTIONS preflight", async () => {
  const kvEnv = donateKvEnv(true);
  const auth = { secret: REGISTRY_SECRET };
  const posted = await donateFetch(kvEnv, "POST", "/donate-hit", { ...auth, body: hit("web", "pageview", 1000) });
  assert.equal(posted.status, 200);
  assert.equal(posted.headers.get("access-control-allow-origin"), "*", "the static donate page can beacon from a browser");
  const preflight = await donateFetch(kvEnv, "OPTIONS", "/donate-hit", {});
  assert.equal(preflight.status, 204, "preflight answers without auth");
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.match(preflight.headers.get("access-control-allow-headers") ?? "", /authorization/);
  const denied = await donateFetch(kvEnv, "POST", "/donate-hit", { body: hit("web", "pageview", 1000) });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("access-control-allow-origin"), "*", "even a 401 carries CORS so the beacon is not opaque-blocked");
});

test("donate: the list caps at the last 1000 entries, dropping the oldest", async () => {
  const kvEnv = donateKvEnv(true);
  const auth = { secret: REGISTRY_SECRET };
  const seeded = Array.from({ length: 1000 }, (_, i) => hit("web", "pageview", 1000 + i));
  kvEnv.USERS.store.set("donate:hits", seeded);
  const appended = await donateFetch(kvEnv, "POST", "/donate-hit", { ...auth, body: hit("telegram", "donate_command", 2000) });
  assert.equal(appended.status, 200);
  const all = (await donateFetch(kvEnv, "GET", "/donate-hits?since=0", auth)).json.hits;
  assert.equal(all.length, 1000, "the list never grows past 1000");
  assert.equal(all[0].ts, 1001, "the oldest seeded hit dropped");
  assert.equal(all[all.length - 1].ts, 2000, "the new hit is last");
  assert.equal(all[all.length - 1].platform, "telegram");
});

test("donate: /donate logs a telegram hit after the reply is sent", async () => {
  const kvEnv = donateKvEnv(true);
  seedRegisteredUser(kvEnv);
  const calls = await sayMsg(kvEnv, USER, "/donate");
  assert.ok(anyMessage(calls, /copticdictionry\.neocities\.org\/donate/), "the donate reply is sent");
  assert.ok(messageTexts(calls).includes(DONATE_TEXT), "the reply is the canonical DONATE_TEXT");
  const hits = kvEnv.USERS.store.get("donate:hits") ?? [];
  assert.equal(hits.length, 1, "exactly one hit is logged");
  assert.equal(hits[0].platform, "telegram");
  assert.equal(hits[0].event, "donate_command");
  assert.equal(hits[0].code, "13580245", "the student's code is logged");
  assert.equal(hits[0].name, "أحمد محمد علي", "the student's name is logged");
  assert.ok(Number.isFinite(hits[0].ts) && hits[0].ts > 0, "the hit is timestamped");
});

test("donate: the FAQ donate phrase logs a hit too", async () => {
  const kvEnv = donateKvEnv(true);
  seedRegisteredUser(kvEnv);
  const calls = await sayMsg(kvEnv, USER, "أنا عايز أتبرع");
  assert.ok(messageTexts(calls).includes(DONATE_TEXT), "the phrase answers with the donate text");
  const hits = kvEnv.USERS.store.get("donate:hits") ?? [];
  assert.equal(hits.length, 1, "the FAQ phrase logs exactly one hit");
  assert.equal(hits[0].platform, "telegram");
  assert.equal(hits[0].event, "donate_command");
  assert.equal(hits[0].code, "13580245");
});

test("donate: the /donate reply is still sent when logging fails", async () => {
  const baseKv = fakeKv();
  // The DO throws only for the donate append — every other store op
  // (user reads/writes) works, so the failure is isolated to logging.
  const kvEnv = {
    ...donateKvEnv(true),
    USERS: {
      ...baseKv,
      get: () => ({
        fetch: async (url, options) => {
          let payload = {};
          try { payload = JSON.parse(String(options?.body ?? "{}")); } catch { /* fall through */ }
          if (payload.op === "donateAppend") throw new Error("DO down");
          return baseKv.get().fetch(url, options);
        },
      }),
    },
  };
  seedRegisteredUser(kvEnv);
  const calls = await sayMsg(kvEnv, USER, "/donate");
  assert.ok(messageTexts(calls).includes(DONATE_TEXT), "the reply is sent even though logging threw");
  assert.equal(kvEnv.USERS.store.get("donate:hits"), undefined, "no hit was stored");
});
