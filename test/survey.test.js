import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { UserStore, parseSurveyInline, validateSurvey, surveyResultsText } from "../src/index.js";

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
const ADMIN = 813894692;
const env = { TELEGRAM_BOT_TOKEN: "test-token", WEBHOOK_SECRET: secret, ASSETS: fakeAssets };

function fakeTelegramApi(calls) {
  let pollSeq = 0;
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    calls.push({ url: String(url), payload });
    if (String(url).endsWith("/sendPoll")) {
      pollSeq += 1;
      return Response.json({ ok: true, result: { message_id: 500 + pollSeq, poll: { id: `poll-${pollSeq}` } } });
    }
    return Response.json({ ok: true, result: { message_id: 900 } });
  };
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
    getAlarm: async () => alarms.at(-1) ?? null,
  };
  const object = new UserStore({ storage }, env);
  return {
    store, alarms, object,
    idFromName: (name) => name,
    get: () => ({ fetch: (url, options) => object.fetch(new Request(url, options)) }),
  };
}
async function update(kvEnv, upd) {
  const calls = [];
  fakeTelegramApi(calls);
  await worker.fetch(new Request("https://bot.test/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(upd),
  }), kvEnv);
  return calls;
}
const say = (kvEnv, userId, text) =>
  update(kvEnv, { message: { text, chat: { id: userId, type: "private" }, from: { id: userId } } });
const sentTo = (calls, id) => calls.filter((c) => c.url.endsWith("/sendMessage") && c.payload.chat_id === id).map((c) => c.payload.text);

test("survey helpers: inline parse, validation, results text", () => {
  assert.deepEqual(parseSurveyInline("سؤال؟ | أ | ب"), { question: "سؤال؟", options: ["أ", "ب"] });
  assert.equal(parseSurveyInline("سؤال بس"), null);
  assert.equal(validateSurvey("س", ["واحد"]).ok, false);
  assert.equal(validateSurvey("س", ["أ", "ب"]).ok, true);
  const text = surveyResultsText({ question: "س؟", options: ["أ", "ب"], closed: false }, [3, 1]);
  assert.match(text, /أ — 3 \(75%\)/u);
  assert.match(text, /إجمالي المصوّتين: 4/u);
});

test("survey: /poll flow previews, «نعم» broadcasts native polls, votes tally live, close stops polls", async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  kv.store.set("user:101", { name: "طالب 1" });
  kv.store.set("user:102", { name: "طالب 2" });
  kv.store.set(`user:${ADMIN}`, { name: "admin" });

  let calls = await say(kvEnv, ADMIN, "/poll");
  assert.match(sentTo(calls, ADMIN).join("\n"), /اكتب سؤال الاستبيان/u);
  calls = await say(kvEnv, ADMIN, "إيه رأيك في الدروس؟");
  assert.match(sentTo(calls, ADMIN).join("\n"), /اكتب الاختيارات/u);
  calls = await say(kvEnv, ADMIN, "ممتازة\nكويسة\nمحتاجة تحسين");
  const preview = sentTo(calls, ADMIN).join("\n");
  assert.match(preview, /معاينة الاستبيان/u);
  assert.match(preview, /إلى 2 مستخدم/u);
  assert.match(preview, /اكتب «نعم»/u);
  assert.equal(kv.store.get("broadcast"), undefined, "nothing sent before confirmation");

  calls = await say(kvEnv, ADMIN, "نعم");
  assert.match(sentTo(calls, ADMIN).join("\n"), /بدأ إرسال الاستبيان إلى 2/u);
  const job = kv.store.get("broadcast");
  assert.ok(job?.surveyId, "broadcast job carries the survey id");
  assert.equal(job.poll.is_anonymous, false, "non-anonymous so poll_answer reports the voter");
  assert.equal(job.poll.allows_revoting, true);

  // Drain the broadcast: each student gets a native poll, mapping recorded.
  const drainCalls = [];
  fakeTelegramApi(drainCalls);
  kv.store.set("bc:perUserDelay", 1);
  await kv.object.broadcastStep();
  const polls = drainCalls.filter((c) => c.url.endsWith("/sendPoll"));
  assert.equal(polls.length, 2);
  assert.deepEqual(polls.map((c) => String(c.payload.chat_id)).sort(), ["101", "102"]);
  assert.equal(polls[0].payload.question, "إيه رأيك في الدروس؟");
  assert.ok(kv.store.get("survey:poll:poll-1"), "poll_id mapped to survey");
  assert.ok(kv.store.get("survey:poll:poll-2"), "poll_id mapped to survey");

  // Votes: 101 -> 0, 102 -> 0, then 102 changes to 2, 101 retracts and re-votes 1.
  const vote = (uid, pollId, optionIds) =>
    update(kvEnv, { poll_answer: { poll_id: pollId, user: { id: uid }, option_ids: optionIds } });
  await vote(101, "poll-1", [0]);
  await vote(102, "poll-2", [0]);
  await vote(102, "poll-2", [2]);
  await vote(101, "poll-1", []);
  await vote(101, "poll-1", [1]);

  calls = await say(kvEnv, ADMIN, "/pollresults");
  const results = sentTo(calls, ADMIN).join("\n");
  assert.match(results, /ممتازة — 0 \(0%\)/u);
  assert.match(results, /كويسة — 1 \(50%\)/u);
  assert.match(results, /محتاجة تحسين — 1 \(50%\)/u);
  assert.match(results, /إجمالي المصوّتين: 2/u);

  calls = await say(kvEnv, ADMIN, "/pollclose");
  assert.match(sentTo(calls, ADMIN).join("\n"), /تم قفل الاستبيان/u);
  const stops = calls.filter((c) => c.url.endsWith("/stopPoll"));
  assert.equal(stops.length, 2, "every recipient poll stopped");

  // A late vote after close is ignored.
  await vote(101, "poll-1", [0]);
  calls = await say(kvEnv, ADMIN, "/pollresults");
  assert.match(sentTo(calls, ADMIN).join("\n"), /كويسة — 1 \(50%\)/u);
});

test("survey: inline /poll form, cancel, and non-admin cannot use it", async () => {
  const kv = fakeKv();
  const kvEnv = { ...env, USERS: kv };
  kv.store.set("user:101", { name: "طالب" });
  kv.store.set(`user:${ADMIN}`, { name: "admin" });

  let calls = await say(kvEnv, ADMIN, "/poll تحب دروس أكتر؟ | أيوه | لا");
  assert.match(sentTo(calls, ADMIN).join("\n"), /معاينة الاستبيان/u);
  calls = await say(kvEnv, ADMIN, "/cancel");
  assert.match(sentTo(calls, ADMIN).join("\n"), /تم إلغاء الاستبيان/u);
  assert.equal(kv.store.get("broadcast"), undefined);

  calls = await say(kvEnv, ADMIN, "/pollresults");
  assert.match(sentTo(calls, ADMIN).join("\n"), /لا يوجد استبيان بعد/u);

  calls = await say(kvEnv, 101, "/poll سؤال؟ | أ | ب");
  assert.ok(!sentTo(calls, 101).some((t) => /معاينة الاستبيان/u.test(t)), "students cannot create surveys");
  assert.equal(kv.store.get("broadcast"), undefined);
});
