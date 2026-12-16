import records from "../data/dictionary.json" with { type: "json" };
import lessonMedia from "./lesson-media.json" with { type: "json" };
import { translateFieldValue } from "./field-translations.js";
import welcomeImageBase64 from "./welcome-image.js";
import { createAdminExtras } from "./admin-extra.js";
import { createAdminExtras2 } from "./admin-extra2.js";
import { createAdminPro } from "./admin-pro.js";
import { createAdminSuite } from "./admin-suite.js";
import { createSecurity } from "./security.js";
import { createProAdmin2 } from "./pro-admin2.js";
import { createProUser2 } from "./pro-user2.js";

const BOT_TITLE = "📖 القاموس القبطي البحيري";
const PAGE_SIZE = 1;
const MAX_MESSAGE_LENGTH = 3900;
const CALLBACK_DATA_MAX_BYTES = 64;
const DEFAULT_ADMIN_IDS = "813894692"; // owner chat id from data/owner_chat_id.txt; override with ADMIN_CHAT_ID
const BROADCAST_BATCH_SIZE = 4;
const BROADCAST_BATCH_DELAY_MS = 1200;
const BROADCAST_DEFAULT_PER_USER_DELAY_MS = 5000;
const BROADCAST_MAX_TRANSIENT_RETRIES = 5;

// Poller (DO alarm-loop bot brain): one Durable Object pulls Telegram updates
// with getUpdates instead of the webhook, so chat costs ~0 Worker requests.
// Long polling: getUpdates waits up to POLL_LONG_TIMEOUT_S for a message, so
// a reply starts the moment the message arrives — no 2–5s poll gap like the
// webhook had none of. Between alarms the loop only sleeps ~0.5s, because the
// waiting happens inside getUpdates, not between alarms. At a 50s long poll
// the idle floor is ~1.7k DO requests/day (far under the 100k budget); while
// a broadcast is active the poll uses timeout 0 so its batches drain fast
// instead of waiting out the long poll. Errors and 409s back off at
// POLL_ERROR_MS so a stuck poller never spins.
const POLL_IDLE_MS = 500;
const POLL_BUSY_MS = 500;
const POLL_DRAIN_MS = 200;
const POLL_ERROR_MS = 5000;
const POLL_LONG_TIMEOUT_S = 50;
const POLL_MAX_UPDATES = 40;
const POLL_OFFSET_KEY = "poll:offset";
const POLL_OFFSET_PUT_MIN_MS = 10000;

// ============================================================================
// Batch 3 admin features: word of the day, favorites, keyword auto-replies,
// daily search limits, usage alerts, broadcast templates, broadcast opt-out,
// inactive-user purge, pin management, health check, per-admin notes, uptime,
// group join/leave notices, contact admin, users CSV export, score reset.
// ============================================================================
const AUTO_REPLY_KEY = "autoreply:list";
const SEARCH_LIMIT_KEY = "searchlimit:daily";
const ALERTS_KEY = "alerts:config";
const TEMPLATES_KEY = "templates:list";
const OPTOUT_KEY = "optout:list";
const NOTES_KEY = "admin:notes";
const BOT_STARTED_AT = Date.now();
globalThis.__copticBotStartedAt = BOT_STARTED_AT;
const BOT_VERSION = "1.1.0";
const wodCache = { value: null, at: 0 };
const autoReplyCache = { value: null, at: 0 };
const searchLimitCache = { value: null, at: 0 };
const alertsCache = { value: null, at: 0 };
const templatesCache = { value: null, at: 0 };
const optOutCache = { value: null, at: 0 };
const notesCache = { value: null, at: 0 };
const lastLookup = new Map(); // chatId -> last searched record summary (favorites source)
const contactCooldown = new Map(); // userId -> last /contact timestamp
const searchCounts = new Map(); // `${userId}:${day}` -> { day, count }

// ---- Batch 4 admin features: feature flags, blacklist, whitelist, custom messages, admin audit, slow mode ----
const FEATURE_FLAGS_KEY = "admin:features";
const BLACKLIST_KEY = "admin:blacklist";
const WHITELIST_KEY = "admin:whitelist";
const WHITELIST_MODE_KEY = "admin:whitelist:mode";
const BAN_MSG_KEY = "admin:banmsg";
const MAINT_MSG_KEY = "admin:maintmsg";
const ADMIN_AUDIT_KEY = "admin:audit:actions";
const SLOW_MODE_KEY = "admin:slowmode";
const BROADCAST_CTRL_KEY = "broadcast:control";
const SCHEDULED_BROADCAST_KEY = "broadcast:scheduled";
const featureFlagsCache = { value: null, at: 0 };
const blacklistCache = { value: null, at: 0 };
const whitelistCache = { value: null, at: 0 };
const whitelistModeCache = { value: null, at: 0 };
const banMsgCache = { value: null, at: 0 };
const maintMsgCache = { value: null, at: 0 };
const slowModeCache = { value: null, at: 0 };
// These two were read with a raw storeCall on every single user message; they
// change only when an admin runs /lockdown or /verifygate.
const lockdownCache = { value: null, at: 0 };
const verifyGateCache = { value: null, at: 0 };
const FEATURE_DEFAULTS = { audio: true, voice_transcribe: true, inline_mode: true, keyboard: true, suggestions: true, gamify: true, contact: true, wod: true, autoreply: true, poller: false, getcode_screenshot: false };
const recentSearches = []; // ring buffer of { userId, name, query, at }
const RECENT_SEARCHES_MAX = 200;
const lastUserSearchAt = new Map(); // userId -> ts (slow mode)
let lastScheduleCheckAt = 0; // in-isolate guard for the scheduled-messages poll
function pushRecentSearch(userId, name, query) {
  recentSearches.push({ userId: String(userId), name: String(name ?? "").slice(0, 40), query: String(query ?? "").slice(0, 80), at: Date.now() });
  if (recentSearches.length > RECENT_SEARCHES_MAX) recentSearches.splice(0, recentSearches.length - RECENT_SEARCHES_MAX);
}
async function featureFlags(env) { const v = await cachedDoGet(env, FEATURE_FLAGS_KEY, featureFlagsCache, {}); return v && typeof v === "object" ? v : {}; }
async function featureEnabled(env, flag) {
  const flags = await featureFlags(env);
  if (Object.prototype.hasOwnProperty.call(flags, flag)) return flags[flag] === true;
  return FEATURE_DEFAULTS[flag] !== false;
}
async function setFeatureFlag(env, flag, on) {
  const flags = await featureFlags(env); flags[flag] = !!on;
  if (env.USERS) await storeCall(env, { op: "put", key: FEATURE_FLAGS_KEY, value: flags });
  invalidateCache(featureFlagsCache);
  // Turning the poller on must also start its alarm loop: a DO only wakes
  // when an alarm is pending, and nothing else schedules one while idle.
  // (2026-11-14: the cutover went silent because this kick was missing.)
  if (flag === "poller" && on && env.USERS) {
    try { await storeCall(env, { op: "pollkick" }); } catch { /* the flag is saved; the scheduled tick heals the loop */ }
  }
}
async function blacklistedWords(env) { const v = await cachedDoGet(env, BLACKLIST_KEY, blacklistCache, []); return Array.isArray(v) ? v : []; }
async function isBlacklistedWord(env, query) { const list = await blacklistedWords(env); const q = normalize(query); return list.some((w) => q === normalize(w) || q.includes(normalize(w))); }
async function addBlacklist(env, word) { const list = await blacklistedWords(env); if (!list.includes(String(word))) list.push(String(word).slice(0, 80)); if (env.USERS) await storeCall(env, { op: "put", key: BLACKLIST_KEY, value: list.slice(-200) }); invalidateCache(blacklistCache); }
async function removeBlacklist(env, word) { const list = (await blacklistedWords(env)).filter((w) => normalize(w) !== normalize(word)); if (env.USERS) await storeCall(env, { op: "put", key: BLACKLIST_KEY, value: list }); invalidateCache(blacklistCache); }
async function whitelistUsers(env) { const v = await cachedDoGet(env, WHITELIST_KEY, whitelistCache, [], SAFETY_CACHE_TTL); return Array.isArray(v) ? v : []; }
async function whitelistModeOn(env) { const v = await cachedDoGet(env, WHITELIST_MODE_KEY, whitelistModeCache, false, SAFETY_CACHE_TTL); return v === true; }
async function setWhitelistMode(env, on) { if (env.USERS) await storeCall(env, { op: "put", key: WHITELIST_MODE_KEY, value: !!on }); invalidateCache(whitelistModeCache); }
async function addWhitelistUser(env, id) { const list = await whitelistUsers(env); if (!list.includes(String(id))) list.push(String(id)); if (env.USERS) await storeCall(env, { op: "put", key: WHITELIST_KEY, value: list.slice(-1000) }); invalidateCache(whitelistCache); }
async function removeWhitelistUser(env, id) { const list = (await whitelistUsers(env)).filter((x) => x !== String(id)); if (env.USERS) await storeCall(env, { op: "put", key: WHITELIST_KEY, value: list }); invalidateCache(whitelistCache); }
async function customBanMessage(env) { const v = await cachedDoGet(env, BAN_MSG_KEY, banMsgCache, ""); return typeof v === "string" ? v : ""; }
async function setBanMessage(env, text) { if (env.USERS) await storeCall(env, { op: "put", key: BAN_MSG_KEY, value: String(text ?? "").slice(0, 500) }); invalidateCache(banMsgCache); }
async function customMaintenanceMessage(env) { const v = await cachedDoGet(env, MAINT_MSG_KEY, maintMsgCache, ""); return typeof v === "string" ? v : ""; }
async function setMaintenanceMessage(env, text) { if (env.USERS) await storeCall(env, { op: "put", key: MAINT_MSG_KEY, value: String(text ?? "").slice(0, 500) }); invalidateCache(maintMsgCache); }
async function logAdminAction(env, userId, action, detail = "") {
  if (!env.USERS) return;
  try {
    const prev = ((await storeCall(env, { op: "get", key: ADMIN_AUDIT_KEY })).value ?? []);
    const list = Array.isArray(prev) ? prev : [];
    list.unshift({ at: new Date().toISOString(), admin: String(userId), action: String(action).slice(0, 60), detail: String(detail ?? "").slice(0, 200) });
    await storeCall(env, { op: "put", key: ADMIN_AUDIT_KEY, value: list.slice(0, 200) });
  } catch { /* non-critical */ }
}
async function readAdminAudit(env) { if (!env.USERS) return []; const v = ((await storeCall(env, { op: "get", key: ADMIN_AUDIT_KEY })).value ?? []); return Array.isArray(v) ? v : []; }
async function slowModeConfig(env) { const v = await cachedDoGet(env, SLOW_MODE_KEY, slowModeCache, { on: false, seconds: 5 }, SAFETY_CACHE_TTL); return v && typeof v === "object" ? v : { on: false, seconds: 5 }; }
async function setSlowModeConfig(env, cfg) { if (env.USERS) await storeCall(env, { op: "put", key: SLOW_MODE_KEY, value: cfg }); invalidateCache(slowModeCache); }
function invalidateAllCaches() {
  for (const c of [wodCache, autoReplyCache, searchLimitCache, alertsCache, templatesCache, optOutCache, notesCache, featureFlagsCache, blacklistCache, whitelistCache, whitelistModeCache, banMsgCache, maintMsgCache, slowModeCache, lockdownCache, verifyGateCache, gamifyCache, apiKeyCache, rateLimitCache, bansCache, maintCache, aliasCache, motdCache, extraAdminsCache, welcomeCache, liveMonCache, rulesCache]) invalidateCache(c);
  for (const c of perStoreCacheObjects) invalidateCache(c);
  registeredCache.clear(); commandMenuReady.clear(); lastLookup.clear();
}
async function broadcastControlState(env) { if (!env.USERS) return { paused: false }; const v = ((await storeCall(env, { op: "get", key: BROADCAST_CTRL_KEY })).value ?? { paused: false }); return v && typeof v === "object" ? v : { paused: false }; }
async function setBroadcastControl(env, state) { if (env.USERS) await storeCall(env, { op: "put", key: BROADCAST_CTRL_KEY, value: state }); }

// ---- Batch 5 admin features: aliases, MOTD, manual points ----
const ALIAS_KEY = "alias:list";
const MOTD_KEY = "motd:text";
const aliasCache = { value: null, at: 0 };
const motdCache = { value: null, at: 0 };
async function aliasList(env) { const v = await cachedDoGet(env, ALIAS_KEY, aliasCache, {}); return v && typeof v === "object" ? v : {}; }
async function setAlias(env, trigger, target) {
  const all = await aliasList(env);
  if (target) all[normalize(trigger)] = String(target).slice(0, 80);
  else delete all[normalize(trigger)];
  if (env.USERS) await storeCall(env, { op: "put", key: ALIAS_KEY, value: all });
  invalidateCache(aliasCache);
}
async function motdText(env) { const v = await cachedDoGet(env, MOTD_KEY, motdCache, ""); return typeof v === "string" ? v : ""; }
async function setMotd(env, text) { if (env.USERS) await storeCall(env, { op: "put", key: MOTD_KEY, value: String(text ?? "").slice(0, 800) }); invalidateCache(motdCache); }
// MOTD is pushed once per UTC day to each user who sends /start.
async function maybeSendMotd(env, chatId, userId) {
  try {
    const text = await motdText(env);
    if (!text) return;
    const user = await getUser(env, userId);
    const today = utcDay();
    if (user?.motdSeen === today) return;
    await telegram(env, "sendMessage", { chat_id: chatId, text: `📢 <b>رسالة اليوم</b>\n\n${escapeHtml(text)}`, parse_mode: "HTML" });
    await saveUser(env, userId, { ...(user ?? {}), motdSeen: today });
  } catch (error) { console.error("MOTD failed", error instanceof Error ? error.message : "unknown error"); }
}
// Manual points awarding (merges into the same gamify score the leaderboard reads).
async function awardPoints(env, targetId, amount) {
  if (!env.USERS) return null;
  const key = "gamify:scores";
  const all = (await storeCall(env, { op: "get", key })).value ?? {};
  const entry = all[String(targetId)] ?? { points: 0, streak: 0, lastDay: "", name: "" };
  entry.points = Math.max(0, (entry.points ?? 0) + Number(amount));
  all[String(targetId)] = entry;
  await storeCall(env, { op: "put", key, value: all });
  return entry.points;
}

// ---- Batch 5 user features: favorites, quiz, voice preference, my stats ----
const quizState = new Map(); // chatId -> { correct, options, at }
const QUIZ_TTL_MS = 15 * 60000;
function pickQuizRecord() {
  for (let tries = 0; tries < 25; tries += 1) {
    const record = records[Math.floor(Math.random() * records.length)];
    if (record?._deleted) continue;
    const meaning = splitMeaning(record.meaning ?? "")[0] ?? "";
    if (meaning.length >= 2 && meaning.length <= 60) return { record, meaning };
  }
  return null;
}
async function beginQuiz(env, chatId) {
  const picked = pickQuizRecord();
  if (!picked) { await telegram(env, "sendMessage", { chat_id: chatId, text: "تعذّر تجهيز سؤال الآن، جرّب مرة أخرى." }); return; }
  const wrong = new Set();
  while (wrong.size < 3) { const other = pickQuizRecord(); if (other && normalize(other.meaning) !== normalize(picked.meaning)) wrong.add(other.meaning); }
  const options = [...wrong].map((m) => ({ m, correct: false }));
  options.splice(Math.floor(Math.random() * 4), 0, { m: picked.meaning, correct: true });
  quizState.set(String(chatId), { correct: options.findIndex((o) => o.correct), options, at: Date.now() });
  if (quizState.size > 500) { for (const [k, v] of quizState) if (Date.now() - v.at > QUIZ_TTL_MS) quizState.delete(k); }
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: `🧠 <b>اختبار سريع!</b>\nما معنى كلمة <b>${escapeHtml(String(picked.record.coptic ?? "").slice(0, 40))}</b> ؟`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [
      [options[0], options[1]].map((o, i) => ({ text: o.m.slice(0, 24), callback_data: `qz|${i}` })),
      [options[2], options[3]].map((o, i) => ({ text: o.m.slice(0, 24), callback_data: `qz|${i + 2}` })),
    ] },
  });
}
async function handleQuizAnswer(env, callback) {
  const answer = (extra = {}) => telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, ...extra });
  const chatId = String(callback.message?.chat?.id ?? "");
  const state = quizState.get(chatId);
  if (!state || Date.now() - state.at > QUIZ_TTL_MS) {
    await answer({ text: "⌛ انتهت صلاحية السؤال. أرسل /quiz لسؤال جديد.", show_alert: true });
    return;
  }
  const chosen = Number(String(callback.data ?? "").split("|")[1]);
  const won = chosen === state.correct;
  quizState.delete(chatId);
  await answer({ text: won ? `🎉 أحسنت! المعنى الصحيح: ${state.options[state.correct].m}` : `❌ خطأ. الصحيح: ${state.options[state.correct].m}`, show_alert: true });
  await telegram(env, "editMessageText", {
    chat_id: callback.message.chat.id,
    message_id: callback.message.message_id,
    text: won ? `🎉 <b>إجابة صحيحة!</b> (${escapeHtml(callback.from?.first_name ?? "")})\n✅ ${escapeHtml(state.options[state.correct].m)}\n\nسؤال جديد: /quiz` : `❌ <b>إجابة خاطئة</b> (${escapeHtml(callback.from?.first_name ?? "")})\n✅ الصحيح: ${escapeHtml(state.options[state.correct].m)}\n\nسؤال جديد: /quiz`,
    parse_mode: "HTML",
  });
}

// ---- v2 new features: quiz v2, lessons, help/language, share, voice prefs ----
// UI language stored per user in user.lang ("ar" default, "en").
async function getUserLang(env, chatId) {
  if (!env.USERS) return "ar";
  const user = await getUser(env, String(chatId));
  return user?.lang === "en" ? "en" : "ar";
}
async function setUserLang(env, userId, lang) {
  const user = (await getUser(env, String(userId))) ?? {};
  await saveUser(env, String(userId), { ...user, lang: lang === "en" ? "en" : "ar" });
}
async function sendHelp(env, chatId) {
  const lang = await getUserLang(env, chatId);
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: helpText(lang),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [
      [{ text: "🧠 اختبار / Quiz", callback_data: "nf|quiz|meaning" }, { text: "🗓 اختبار اليوم", callback_data: "nf|dailyquiz" }],
      [{ text: "🔊 صوت مرة / 3 مرات", callback_data: "nf|voicesettings" }],
      [{ text: "🔘 القوائم / Menu", callback_data: "nf|menu" }],
      [{ text: "العربية 🇪🇬", callback_data: "nf|lang|ar" }, { text: "English 🇬🇧", callback_data: "nf|lang|en" }],
    ] },
  });
}
async function beginQuizV2(env, chatId, type = "meaning") {
  const q = pickQuizV2Question(type);
  if (!q) { await telegram(env, "sendMessage", { chat_id: chatId, text: "تعذّر تجهيز سؤال الآن، جرّب مرة أخرى." }); return; }
  quizState.set(String(chatId), { correct: q.correctIndex, options: q.options.map((o) => ({ m: o.label, correct: o.correct })), at: Date.now(), type: "v2", answerText: q.answerText });
  if (quizState.size > 500) { for (const [k, v] of quizState) if (Date.now() - v.at > QUIZ_TTL_MS) quizState.delete(k); }
  const typeLabel = q.type === "coptic" ? "الكلمة القبطية" : q.type === "english" ? "المعنى الإنجليزي" : "المعنى";
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: `🧠 <b>اختبار (${escapeHtml(typeLabel)})</b>\\n${q.prompt}`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [
      [q.options[0], q.options[1]].map((o, i) => ({ text: String(o.label).slice(0, 24), callback_data: `nf|q2|${i}` })),
      [q.options[2], q.options[3]].map((o, i) => ({ text: String(o.label).slice(0, 24), callback_data: `nf|q2|${i + 2}` })),
    ] },
  });
}
async function handleQuizV2Answer(env, callback) {
  const answer = (extra = {}) => telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, ...extra });
  const chatId = String(callback.message?.chat?.id ?? "");
  const state = quizState.get(chatId);
  if (!state || state.type !== "v2" || Date.now() - state.at > QUIZ_TTL_MS) {
    await answer({ text: "⌛ انتهت صلاحية السؤال. أرسل /dailyquiz لسؤال جديد.", show_alert: true });
    return;
  }
  const chosen = Number(String(callback.data ?? "").split("|")[2]);
  const won = chosen === state.correct;
  quizState.delete(chatId);
  const correctText = String(state.options[state.correct]?.m ?? state.answerText ?? "");
  await answer({ text: won ? `🎉 أحسنت! الصحيح: ${correctText}` : `❌ خطأ. الصحيح: ${correctText}`, show_alert: true });
  await telegram(env, "editMessageText", {
    chat_id: callback.message.chat.id,
    message_id: callback.message.message_id,
    text: won ? `🎉 <b>إجابة صحيحة!</b>\\n✅ ${escapeHtml(correctText)}\\n\\nسؤال جديد: /dailyquiz` : `❌ <b>إجابة خاطئة</b>\\n✅ الصحيح: ${escapeHtml(correctText)}\\n\\nسؤال جديد: /dailyquiz`,
    parse_mode: "HTML",
  });
}
async function handleNewFeaturesCallback(env, callback) {
  const parts = String(callback.data ?? "").split("|");
  const action = parts[1];
  const chatId = callback.message?.chat?.id;
  const userId = String(callback.from?.id ?? chatId ?? "");
  const answer = (extra = {}) => telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, ...extra });
  if (action === "q2") return handleQuizV2Answer(env, callback);
  // Share-word display was removed 2026-12-09 (user order): old share
  // buttons in old messages just dismiss silently; nothing is sent.
  if (action === "share") { await answer({}); return; }
  if (action === "menu") return sendRootMenus(env, chatId, userId);
  if (action === "quiz") return beginQuizV2(env, chatId, parts[2] || "meaning");
  if (action === "dailyquiz") return beginQuizV2(env, chatId, dailyQuizType());
  if (action === "lang") {
    await setUserLang(env, userId, parts[2]);
    await answer({ text: parts[2] === "en" ? "Language: English" : "اللغة: العربية" });
    await sendHelp(env, chatId);
    return;
  }
  if (action === "voice") {
    const repeats = Number(parts[2]) === 1 ? 1 : 3;
    await setVoiceRepeats(env, userId, repeats);
    await answer({ text: repeats === 1 ? "🔊 النطق: مرة واحدة" : "🔊 النطق: 3 مرات" });
    return;
  }
  if (action === "voicesettings") {
    const current = await voiceRepeatCount(env, chatId);
    await telegram(env, "sendMessage", {
      chat_id: chatId,
      text: `🔊 <b>إعدادات الصوت</b>\\n\\nالتكرار الحالي للنطق المُولَّد: <b>${current === 1 ? "مرة واحدة" : "3 مرات"}</b>\\n(الأصوات البشرية المسجلة تبقى كما هي.)`,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "1️⃣ مرة واحدة", callback_data: "nf|voice|1" }, { text: "3️⃣ 3 مرات", callback_data: "nf|voice|3" }]] },
    });
    return;
  }
}
// Per-user voice preference: the stored word voice stays, only auto-sending changes.
async function voiceAutoOn(env, chatId) {
  if (!env.USERS || Number(chatId) <= 0) return true; // groups and storage-less keep the default
  const user = await getUser(env, String(chatId));
  return user?.voiceOff !== true;
}
// v2: per-user generated-voice repeat count (1 or 3). Default 3 (existing behaviour).
// Recorded voices keep the global repeat behaviour; only the generated path uses this.
async function voiceRepeatCount(env, chatId) {
  if (!env.USERS || Number(chatId) <= 0) return 3;
  const user = await getUser(env, String(chatId));
  return user?.voiceRepeats === 1 ? 1 : 3;
}
async function setVoiceRepeats(env, userId, repeats) {
  const user = (await getUser(env, String(userId))) ?? {};
  await saveUser(env, String(userId), { ...user, voiceRepeats: repeats === 1 ? 1 : 3 });
}

// ---- menu builder: admin-made menus and buttons (MenuBuilder-style) ----
// Menus + buttons live in the Durable Object (key menus:v1) via storeCall, so
// adding a menu or button needs no code change or redeploy. Button actions:
// text, photo, video, audio, document (Telegram file_id sent on tap), url
// (opens outside), popup (alert), submenu (opens another menu), command
// (runs an existing bot command). Video lessons are the built-in menu
// "🎬 دروس فيديو" whose buttons are video actions.
// Request budget (2026-11-06): every tap on a /menu button used to read the
// menus from the Durable Object 2-3 times (nav lookup + menu resolution + the
// button itself), and the DO has its own free daily request allowance that is
// spent as fast as the Worker's. One short-lived in-isolate copy removes all of
// those repeated reads; every write path clears it immediately, so a menu edit
// is visible on the very next tap in this isolate and after MENUS_CACHE_MS at
// worst in another one. Readers get a clone so nobody can mutate the cache.
const MENUS_CACHE_MS = 30000;
// Keyed by the storage binding itself (one per isolate in production, a fresh
// object per test locally), so two storages can never read each other's menus.
const menusCache = new WeakMap();
function invalidateMenusCache(env) {
  if (env?.USERS) menusCache.delete(env.USERS);
  else menusCache.delete(globalThis);
}
async function loadMenus(env) {
  if (!env.USERS) return { menus: [] };
  const now = Date.now();
  const cached = menusCache.get(env.USERS);
  if (cached && now - cached.at < MENUS_CACHE_MS) return structuredClone(cached.value);
  try {
    const normalized = normalizeMenus((await storeCall(env, { op: "get", key: MENUS_KEY })).value);
    menusCache.set(env.USERS, { value: normalized, at: now });
    return structuredClone(normalized);
  } catch (error) {
    console.error("Menus load failed", error instanceof Error ? error.message : "unknown error");
    return { menus: [] };
  }
}
async function saveMenus(env, menus) {
  if (!env.USERS) return false;
  invalidateMenusCache(env);
  try {
    await storeCall(env, { op: "put", key: MENUS_KEY, value: normalizeMenus(menus) });
    return true;
  } catch (error) {
    console.error("Menus save failed", error instanceof Error ? error.message : "unknown error");
    return false;
  }
}
async function ensureVideoMenuStored(env) {
  const stored = await loadMenus(env);
  const { menus, menu, created } = ensureVideoMenu(stored);
  if (created) await saveMenus(env, menus);
  return { menus, menu };
}
// Menu fix (2026-11-05): a menu tap must never die silently. Telegram
// rejects sendMessage with an empty inline keyboard (400) and any bad HTML
// in parse_mode (400); telegram() only logs those, so the user saw nothing
// at all. This helper drops an empty keyboard, then retries once as plain
// text, then once more with no markup at all, so the user always sees
// something (or a clear error message from the caller).
function menuMarkupHasRows(replyMarkup) {
  const rows = replyMarkup?.inline_keyboard ?? replyMarkup?.keyboard ?? null;
  return Array.isArray(rows) && rows.some((row) => Array.isArray(row) && row.length > 0);
}
async function sendMenuMessage(env, chatId, text, replyMarkup) {
  const markup = menuMarkupHasRows(replyMarkup) ? replyMarkup : undefined;
  let res = await telegram(env, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", ...(markup ? { reply_markup: markup } : {}) });
  if (res?.ok) return res;
  res = await telegram(env, "sendMessage", { chat_id: chatId, text, ...(markup ? { reply_markup: markup } : {}) });
  if (res?.ok) return res;
  return telegram(env, "sendMessage", { chat_id: chatId, text });
}
// The learning web app (public/learn-app/index.html) is served as a static
// asset from this Worker, so opening it costs no Worker request; the lesson
// content loads from lessons.json and the media from public Drive links.
const LEARN_APP_URL = "https://coptic-dictionary-bot.abr429701.workers.dev/learn-app/?v=3";
async function sendRootMenus(env, chatId, userId = chatId) {
  // Going home leaves the certificate flow and the get-code flow: a later
  // text must search the dictionary again instead of being read as a code,
  // a name or a phone number.
  const rootUser = await getUser(env, userId);
  if (rootUser?.certAwaiting || rootUser?.faqCertLevel || rootUser?.faqLearnLevel || rootUser?.getcodeStep || rootUser?.getcodeScreenshotAwaiting || rootUser?.copticNameAwaiting || rootUser?.translateAwaiting || rootUser?.oralQuiz || rootUser?.oralQuizBuild || rootUser?.oralQuizEdit) await saveUser(env, userId, { ...rootUser, certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, copticNameAwaiting: undefined, translateAwaiting: undefined, oralQuiz: undefined, oralQuizBuild: undefined, oralQuizEdit: undefined });
  const stored = await loadMenus(env);
  const roots = rootMenus(stored);
  if (!roots.length) {
    await sendMenuMessage(env, chatId, "🔘 لا توجد قوائم مخصصة بعد.\n(للأدمن: أنشئ أول قائمة من /menuadmin)");
    return;
  }
  await setMenuNav(env, userId, null);
  // No inline, ever (user 2026-11-13): the root list is a reply keyboard
  // of the root menu titles, exactly as before.
  await sendMenuMessage(env, chatId, "أختر المستوى لبدء تعلم اللغة القبطية", buildRootReplyKeyboard(stored, { isAdmin: isAdmin(env, userId) }));
}

// Back to dictionary search: leaves any menu (and any cert/get-code flow,
// like going home) and drops the reply keyboard, so the next typed word
// searches the dictionary instead of being read as a code or a menu tap.
async function beginSearchMode(env, chatId, userId) {
  const searchUser = await getUser(env, userId);
  if (searchUser?.certAwaiting || searchUser?.faqCertLevel || searchUser?.faqLearnLevel || searchUser?.getcodeStep || searchUser?.getcodeScreenshotAwaiting || searchUser?.copticNameAwaiting || searchUser?.translateAwaiting || searchUser?.oralQuiz || searchUser?.oralQuizBuild || searchUser?.oralQuizEdit) await saveUser(env, userId, { ...searchUser, certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, copticNameAwaiting: undefined, translateAwaiting: undefined, oralQuiz: undefined, oralQuizBuild: undefined, oralQuizEdit: undefined });
  await setMenuNav(env, userId, null);
  await telegram(env, "sendMessage", { chat_id: chatId, text: "🔍 اكتب الكلمة للبحث في القاموس.", reply_markup: { remove_keyboard: true } });
}
// ---- bulk "learn" lessons import (/importlearn, admin only) -----------------
// The frozen manifest (src/learn-manifest.js) holds the lessons; each Drive
// file is downloaded once, uploaded to Telegram once, and the Telegram
// file_id is stored in the Durable Object (LEARN_IMPORT_KEY). Menus are
// rebuilt from completed items only, so a lesson button never exists without
// every item ready. ONE run imports EVERYTHING: the command answers at once
// and the import continues in the background (ctx.waitUntil) until all
// pending files are done; the admin gets a completion message. State is
// saved after every item, so an interrupted run resumes where it stopped.
async function loadImportState(env) {
  if (!env.USERS) return emptyImportState();
  try {
    return normalizeImportState((await storeCall(env, { op: "get", key: LEARN_IMPORT_KEY })).value);
  } catch (error) {
    console.error("Learn import state load failed", error instanceof Error ? error.message : "unknown error");
    return emptyImportState();
  }
}
async function saveImportState(env, state) {
  if (!env.USERS) return false;
  try {
    await storeCall(env, { op: "put", key: LEARN_IMPORT_KEY, value: { ...state, updatedAt: new Date().toISOString() } });
    return true;
  } catch (error) {
    console.error("Learn import state save failed", error instanceof Error ? error.message : "unknown error");
    return false;
  }
}
// Cancel flag for the learn import (2026-11-13): /importlearn cancel
// writes { at } to this key; a running import checks it before picking
// up each new file and stops when the flag is newer than the run's start.
// A flag older than the run's start is stale and ignored, so no clearing
// is needed — a cancel never blocks a later run.
export const LEARN_IMPORT_CANCEL_KEY = "learn-import:cancel:v1";
async function loadImportCancel(env) {
  if (!env.USERS) return null;
  try {
    const value = (await storeCall(env, { op: "get", key: LEARN_IMPORT_CANCEL_KEY })).value;
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}
async function saveImportCancel(env, value) {
  if (!env.USERS) return false;
  try {
    await storeCall(env, { op: "put", key: LEARN_IMPORT_CANCEL_KEY, value });
    return true;
  } catch {
    return false;
  }
}
async function rebuildLearnMenus(env, state) {
  const stored = await loadMenus(env);
  const { menus } = buildLearnMenus(LEARN_LEVELS, state);
  // Delete the previously stored learn menus ENTIRELY (the old layout:
  // level menus with per-lesson submenus and one button per item) and
  // write the new ones (two level menus, one button per lesson).
  // Everything else is preserved by the merge.
  const purged = (stored.menus ?? []).filter((m) => !String(m?.id ?? "").startsWith("m_learn_"));
  return saveMenus(env, mergeMenus({ menus: purged }, menus));
}
// In-memory guard: two overlapping /importlearn runs would upload the same
// pending files twice. The webhook serializes updates, but the import itself
// runs outside that chain (ctx.waitUntil), so guard here instead.
const learnImportRuns = new Set();
async function runLearnImportAll(env, chatId) {
  const runStartedAt = Date.now();
  const state = await loadImportState(env);
  const items = learnUploadItems(LEARN_LEVELS);
  if (!state.startedAt) state.startedAt = new Date().toISOString();
  // Whether the manifest changed since this state was written. A state
  // without a recorded hash differs from every hash — it is untrusted and
  // gets a full re-import below (see isImportStateTrusted).
  const currentHash = learnManifestHash(LEARN_LEVELS);
  const hashChanged = state.manifestHash !== currentHash;
  // Take the Durable Object lock so a cron tick and a manual /importlearn
  // never upload twice.
  state.importRunningSince = new Date().toISOString();
  await saveImportState(env, state);
  const errors = [];
  try {
    // A manifest change re-uploads only the items whose Drive file actually
    // changed (driveId mismatch); everything else is skipped as done. An
    // untrusted state re-imports EVERYTHING once — its file_ids cannot be
    // matched to Drive files, and lesson ids may have shifted (a deleted
    // lesson renumbers the ones after it), so trusting its keys would send
    // the wrong videos.
    const pending = isImportStateTrusted(state) ? learnPendingItems(state, items, hashChanged) : items;
    // Fast import (2026-11-13): LEARN_IMPORT_CONCURRENCY files at once —
    // each file is a Drive download plus a Telegram upload, both I/O, so
    // one-at-a-time wasted most of the run waiting — with a retry on
    // flood-control and transient errors (see uploadWithRetry in
    // learn-import.js). State saves are chained through one promise so
    // concurrent completions cannot clobber each other's full-state put;
    // the in-memory state is the union, and the final save below writes
    // it all. The old sequential loop took 20+ minutes for 50 files and
    // failed 30 of them with no retry.
    let saveQueue = Promise.resolve();
    const saveState = () => {
      saveQueue = saveQueue.then(() => saveImportState(env, state));
      return saveQueue;
    };
    await runImportUploads(pending, (item, signal) => uploadLearnFile(env, chatId, item, undefined, signal), async (item, result) => {
      if (result.cancelled) {
        // Cancelled mid-upload: leave the item as it was (pending/failed)
        // so the next run retries it; do not count it as failed.
        await saveState();
        return;
      }
      if (result.ok) {
        state.items[item.key] = { status: "done", fileId: result.uploaded.fileId, fileUniqueId: result.uploaded.fileUniqueId, driveId: item.driveId, error: "", at: new Date().toISOString() };
      } else {
        const reason = result.error instanceof Error ? result.error.message : "unknown error";
        state.items[item.key] = { status: "failed", fileId: "", fileUniqueId: "", driveId: item.driveId, error: reason.slice(0, 300), at: new Date().toISOString() };
        errors.push(`${item.title} (${item.kind}): ${reason.slice(0, 200)}`);
      }
      // Save after every item: if the platform interrupts the run, the next
      // /importlearn resumes instead of re-uploading the same files.
      await saveState();
    }, {
      // Cancel: /importlearn cancel writes a timestamp to the cancel key;
      // a flag newer than this run's start stops the pool from picking
      // up new files. In-flight uploads finish and their file_ids are
      // saved, so a later /importlearn resumes from where it stopped.
      isCancelled: async () => {
        const flag = await loadImportCancel(env);
        return Boolean(flag?.at && Date.parse(flag.at) > runStartedAt);
      },
    });
    await saveQueue;
    // Cancelled mid-run: do NOT record the manifest hash (the tick will
    // restart the import on its own within 5 minutes, or /importlearn
    // starts it at once), but rebuild the menus so the lessons that ARE
    // ready appear.
    const cancelFlag = await loadImportCancel(env);
    if (cancelFlag?.at && Date.parse(cancelFlag.at) > runStartedAt) {
      await rebuildLearnMenus(env, state);
      const progress = importProgress(state, items);
      await telegram(env, "sendMessage", { chat_id: chatId, text: `🛑 تم إلغاء الاستيراد.\n\n${learnProgressText(progress)}\n\nشغّل /importlearn لاستكمال الاستيراد من حيث توقف.`, parse_mode: "HTML" });
      return;
    }
    state.manifestHash = currentHash;
    state.stateVersion = 2;
    await saveImportState(env, state);
    await rebuildLearnMenus(env, state);
    const progress = importProgress(state, items);
    const failedErrors = items
      .filter((item) => state.items[item.key]?.status === "failed")
      .map((item) => `${item.title} (${item.kind}): ${String(state.items[item.key]?.error ?? "").slice(0, 200)}`);
    await telegram(env, "sendMessage", { chat_id: chatId, text: `${learnProgressText(progress, errors.length ? errors : failedErrors)}\n\n🔄 تم حذف القوائم المخزنة القديمة وبناء قوائم الدروس الجديدة (كل درس زر واحد).`, parse_mode: "HTML" });
  } finally {
    state.importRunningSince = "";
    await saveImportState(env, state);
  }
}
// Scheduled learn auto-sync (2026-11-13): the deploy workflow's sync job
// regenerates src/learn-manifest.js from the Sheet every 30 minutes and
// commits it when it changed; the deploy that follows carries the new
// manifest. This tick (every 5 minutes) notices the new manifest hash and
// re-imports ONLY the media whose Drive file actually changed, then rebuilds
// the stored level menus. No-op when nothing changed (one DO read per tick);
// the first tick after this ships adopts the old import state (backfills
// driveIds) instead of re-uploading everything.
const LEARN_AUTO_IMPORT_LOCK_MS = 30 * 60 * 1000;
async function maybeAutoImportLearn(env, ctx) {
  if (!env.USERS) return;
  const state = await loadImportState(env);
  const items = learnUploadItems(LEARN_LEVELS);
  const currentHash = learnManifestHash(LEARN_LEVELS);
  const hashChanged = state.manifestHash !== currentHash;
  const trusted = isImportStateTrusted(state);
  const pending = trusted ? learnPendingItems(state, items, hashChanged) : items;
  if (!pending.length && !hashChanged && trusted) return;
  if (state.importRunningSince && Date.now() - Date.parse(state.importRunningSince) < LEARN_AUTO_IMPORT_LOCK_MS) return;
  const adminId = DEFAULT_ADMIN_IDS;
  if (learnImportRuns.has(adminId)) return;
  const progress = importProgress(state, items);
  await telegram(env, "sendMessage", {
    chat_id: adminId,
    text: hashChanged
      ? `🔄 <b>تحديث تلقائي للدروس</b>\n\nالشيت اتغير — جارٍ رفع ${pending.length} ملف جديد وتحديث القوائم…`
      : learnImportStartText(progress),
    parse_mode: "HTML",
  });
  learnImportRuns.add(adminId);
  const run = runLearnImportAll(env, adminId).catch((error) => {
    console.error("Learn auto-import run failed", error instanceof Error ? error.message : "unknown error");
  }).finally(() => learnImportRuns.delete(adminId));
  // Tests call scheduled without a Workers ctx: await inline to stay deterministic.
  if (ctx?.waitUntil) ctx.waitUntil(run);
  else await run;
}
async function handleImportLearn(env, chatId, userId, text, ctx) {
  if (!isAdmin(env, userId)) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "⛔ هذا الأمر للأدمن فقط." });
    return;
  }
  const action = parseImportLearnArg(text);
  if (action === "usage") {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "✏️ الاستخدام:\n/importlearn — استيراد كل دروس القبطي مرة واحدة (في الخلفية، وستصلك رسالة عند الانتهاء)\n/importlearn status — حالة الاستيراد\n/importlearn cancel — إلغاء الاستيراد الجاري\n/importlearn reset — مسح حالة الاستيراد وقوائم الدروس" });
    return;
  }
  if (action === "reset") {
    const stored = await loadMenus(env);
    const kept = stored.menus.filter((m) => !String(m.id ?? "").startsWith("m_learn_"));
    await saveMenus(env, { menus: kept });
    await saveImportState(env, emptyImportState());
    await telegram(env, "sendMessage", { chat_id: chatId, text: "🗑 تم مسح حالة استيراد الدروس وقوائم «المستوى الأول/الثاني». شغّل /importlearn للبدء من جديد." });
    return;
  }
  if (action === "cancel") {
    await saveImportCancel(env, { at: new Date().toISOString() });
    await telegram(env, "sendMessage", { chat_id: chatId, text: "🛑 جارٍ إلغاء الاستيراد الحالي… سيتوقف قبل بدء أي ملف جديد، وسأرسل لك رسالة عند التوقف." });
    return;
  }
  const state = await loadImportState(env);
  const items = learnUploadItems(LEARN_LEVELS);
  if (action === "status") {
    const progress = importProgress(state, items);
    await telegram(env, "sendMessage", { chat_id: chatId, text: learnProgressText(progress), parse_mode: "HTML" });
    return;
  }
  const progress = importProgress(state, items);
  // A manifest change (a Drive file replaced in the Sheet) leaves every
  // status "done" but makes some driveIds stale — that is NOT complete:
  // fall through to the run, which re-uploads only the changed files. An
  // untrusted state is never complete either (its file_ids cannot be
  // matched to Drive files).
  const manifestChanged = state.manifestHash !== learnManifestHash(LEARN_LEVELS);
  if (progress.complete && !manifestChanged && isImportStateTrusted(state)) {
    // The stored menus may still be the old importer's (one button per
    // item): delete them entirely and write the new one-button-per-lesson
    // menus, even though nothing is left to upload.
    await rebuildLearnMenus(env, state);
    await telegram(env, "sendMessage", { chat_id: chatId, text: `${learnProgressText(progress)}\n\n🔄 تم حذف القوائم المخزنة القديمة وبناء قوائم الدروس الجديدة (كل درس زر واحد).`, parse_mode: "HTML" });
    return;
  }
  if (learnImportRuns.has(chatId)) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "⏳ الاستيراد جارٍ بالفعل — سأرسل لك رسالة عند الانتهاء." });
    return;
  }
  // The Durable Object lock: a run started by the 5-minute tick (or by
  // another /importlearn) is already uploading. Starting a second one
  // would upload the same files twice and both runs would trip Telegram's
  // flood control — that is what made the retry crawl. The tick checks
  // this same lock; the manual command did not, until now. A lock older
  // than 30 minutes is stale (a run that died without clearing it) and
  // does not block.
  if (state.importRunningSince && Date.now() - Date.parse(state.importRunningSince) < LEARN_AUTO_IMPORT_LOCK_MS) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "⏳ الاستيراد جارٍ بالفعل — سأرسل لك رسالة عند الانتهاء." });
    return;
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text: learnImportStartText(progress), parse_mode: "HTML" });
  learnImportRuns.add(chatId);
  const run = runLearnImportAll(env, chatId).catch((error) => {
    console.error("Learn import run failed", error instanceof Error ? error.message : "unknown error");
  }).finally(() => learnImportRuns.delete(chatId));
  // Tests call fetch without a Workers ctx: await inline to stay deterministic.
  if (ctx?.waitUntil) ctx.waitUntil(run);
  else await run;
}

// FAQ level choice (4 Dec 2026, direct entry): after a certificate /
// learning question the user answers with a NUMBER — 1 or 2 (Western or
// Arabic-Indic digits), or the level words themselves («المستوى الأول»,
// «level one»). Anything else → null, and the caller re-sends the choice.
function parseFaqLevelChoice(text) {
  const digits = normalizeGetCodePhone(text);
  if (digits === "1" || digits === "2") return digits;
  const tokens = normalizeFaqText(text).split(" ");
  if (tokens.includes("الاول") || tokens.includes("one") || tokens.includes("first")) return "1";
  if (tokens.includes("الثاني") || tokens.includes("التاني") || tokens.includes("two") || tokens.includes("second")) return "2";
  return null;
}

// Certificate flow (src/certificates.js): the level menu's last button
// ("الحصول على شهادة ...") starts it; the next text the user sends is
// their code, handled by the certAwaiting hook below.
async function beginCertFlow(env, chatId, userId, level) {
  const user = await getUser(env, userId);
  await saveUser(env, userId, { ...(user ?? {}), certAwaiting: level, faqCertLevel: undefined, faqLearnLevel: undefined });
  await telegram(env, "sendMessage", { chat_id: chatId, text: "أدخل الرقم الكودي. " });
}
async function handleCertCode(env, chatId, code, level) {
  // The Apps Script showed "typing" while it searched; same here, so the
  // user sees the bot is working on the code instead of silence.
  await telegram(env, "sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => null);
  const result = await lookupCertificate(code, level);
  if (result.kind === "photo") {
    if (result.bytes) {
      // The certificate bytes were downloaded once by lookupCertificate;
      // upload them as a file (same multipart pattern as sendWelcome).
      // Passing a Google export URL to Telegram instead hung the webhook
      // with no timeout when Google rendered slowly — nothing was sent.
      try {
        const form = new FormData();
        form.append("chat_id", String(chatId));
        form.append("caption", result.caption);
        form.append("parse_mode", "HTML");
        form.append("photo", new Blob([result.bytes], { type: result.contentType || "image/png" }), result.fileName || "certificate.png");
        const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`, {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(30000),
        });
        const uploaded = await response.json().catch(() => ({}));
        if (response.ok && uploaded.ok) return;
        await telegram(env, "sendMessage", { chat_id: chatId, text: `⚠️ عذراً، لم أتمكن من إرسال الشهادة كصورة.\nالسبب من تليجرام: ${uploaded?.description ?? `خطأ ${response.status}`}` });
      } catch (e) {
        await telegram(env, "sendMessage", { chat_id: chatId, text: `⚠️ عذراً، لم أتمكن من إرسال الشهادة كصورة.\nالسبب: ${e instanceof Error ? e.message : "unknown"}` });
      }
      return;
    }
    const res = await telegram(env, "sendPhoto", { chat_id: chatId, photo: result.url, caption: result.caption, parse_mode: "HTML" });
    if (!res?.ok) {
      await telegram(env, "sendMessage", { chat_id: chatId, text: `⚠️ عذراً، لم أتمكن من إرسال الشهادة كصورة.\nالسبب من تليجرام: ${res?.description ?? "unknown"}` });
    }
    return;
  }
  if (result.kind === "text" || result.kind === "error") {
    await telegram(env, "sendMessage", { chat_id: chatId, text: result.text, parse_mode: "HTML", disable_web_page_preview: true });
    return;
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text: "الرقم الكودي غير صحيح." });
}
// Shared get-code registry (2026-11-28, cross-platform sync): the
// Telegram Worker's UserStore DO is the single source of truth for
// name+code by phone. The key is the resolved registry key
// (resolveGetCodeRegistryKey — canonical 12-digit "20..." when the
// phone has one, folded digits otherwise), so ANY number syncs, not
// just Egyptian ones. Telegram itself reads/writes the DO
// in-process (helpers below, no HTTP, no secret). WhatsApp + Messenger
// reach the same entries through the /getcode-registry endpoints
// (bearer secret GETCODE_REGISTRY_SECRET — set with the SAME value on
// all three deployments; without it the endpoints reject). Phones and
// codes are never logged.
async function getCodeRegistryEntry(env, registryKey) {
  if (!env.USERS || !registryKey) return null;
  try {
    const value = (await storeCall(env, { op: "get", key: getCodeRegistryKey(registryKey) })).value ?? null;
    if (!value || typeof value !== "object") return null;
    const name = String(value.name ?? "").trim();
    const code = String(value.code ?? "").trim();
    if (!name || !code) return null;
    return { name, code };
  } catch {
    return null;
  }
}

async function setCodeRegistryEntry(env, registryKey, name, code) {
  if (!env.USERS || !registryKey) return false;
  try {
    await storeCall(env, { op: "put", key: getCodeRegistryKey(registryKey), value: { name: String(name), code: String(code), updatedAt: new Date().toISOString() } });
    return true;
  } catch {
    return false;
  }
}

// Shafawy grade identity (2026-11-29): the get-code registry entry (by
// phone) is the source of truth for name + code; the user record's
// get-code fields are the fallback; Telegram's first name is the last
// resort (code blank — the Apps Script appends instead of upserting).
async function resolveShafawyIdentity(env, quizUser, message) {
  const phone = String(quizUser?.getcodePhone ?? "").trim();
  if (phone) {
    const entry = await getCodeRegistryEntry(env, resolveGetCodeRegistryKey(phone));
    if (entry) return { name: entry.name, code: entry.code, phone };
  }
  return {
    name: String(quizUser?.getcodeScreenshotName ?? quizUser?.name ?? message?.from?.first_name ?? "").trim(),
    code: String(quizUser?.getcodeScreenshotCode ?? "").trim(),
    phone,
  };
}

async function deleteCodeRegistryEntry(env, registryKey) {
  if (!env.USERS || !registryKey) return false;
  try {
    await storeCall(env, { op: "delete", key: getCodeRegistryKey(registryKey) });
    return true;
  } catch {
    return false;
  }
}

function getCodeRegistryAuthOk(request, env) {
  const secret = String(env?.GETCODE_REGISTRY_SECRET ?? "").trim();
  if (!secret) return false;
  return (request.headers.get("authorization") ?? "") === `Bearer ${secret}`;
}

// /donate usage tracking (2026-12-10, user-approved): every /donate
// reply on Telegram, every donate-page view and every donate-link tap
// on any platform is one hit in the DO list `donate:hits` (capped at
// the last 1000 — older entries drop). A separate digest worker polls
// GET /donate-hits?since=<last-seen-ms> every 15 min; this Worker
// only logs. Hits carry code+name when the student is known, so the
// digest can say WHO donated/asked — never a raw PSID/LID or token.
const DONATE_HITS_KEY = "donate:hits";
const DONATE_HITS_MAX = 1000;
const DONATE_PLATFORMS = ["telegram", "whatsapp", "messenger", "web"];
const DONATE_EVENTS = ["donate_command", "pageview", "instapay_click", "kofi_click", "copy_click"];
// Validate + normalize a hit body; null when platform/event are not
// one of the known values. Optional strings are trimmed and capped;
// ts is the client's when sane, else the server stamps it.
function normalizeDonateHit(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const platform = String(body.platform ?? "").trim();
  const event = String(body.event ?? "").trim();
  if (!DONATE_PLATFORMS.includes(platform) || !DONATE_EVENTS.includes(event)) return null;
  const ts = Number(body.ts);
  return {
    platform,
    event,
    code: String(body.code ?? "").trim().slice(0, 20),
    name: String(body.name ?? "").trim().slice(0, 60),
    detail: String(body.detail ?? "").trim().slice(0, 200),
    ts: Number.isFinite(ts) && ts > 0 ? Math.floor(ts) : Date.now(),
  };
}
async function appendDonateHit(env, hit) {
  if (!env.USERS || !hit) return false;
  try {
    await storeCall(env, { op: "donateAppend", value: hit });
    return true;
  } catch {
    return false;
  }
}
async function readDonateHits(env) {
  if (!env.USERS) return [];
  try {
    const value = (await storeCall(env, { op: "get", key: DONATE_HITS_KEY })).value ?? [];
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
// Record one hit, fail silent by design: logging must NEVER break or
// delay a reply — the caller sends the reply first, then calls this.
async function recordDonateHit(env, hit) {
  const valid = normalizeDonateHit(hit);
  if (!valid) return;
  await appendDonateHit(env, valid);
}
// Identity for a Telegram donate hit: the student's code+name when
// known (get-code record), else the Telegram display name.
function donateIdentity(user, message) {
  return {
    code: String(user?.getcodeScreenshotCode ?? "").trim(),
    name: String(user?.getcodeScreenshotName ?? user?.name ?? displayName(message?.from) ?? "").trim(),
  };
}

// "الحصول على الرقم الكودي": the in-bot version of the Apps Script web
// form (see src/getcode.js). Two steps — phone first, then name — kept
// in the user record (getcodeStep/getcodePhone) and read by the hook
// below. The storage happens in apps-script/Code.gs (generateAndStoreCode,
// copied verbatim from the registration project); the bot only shows the
// returned code (plus a ready WhatsApp link, which is how the admin
// verifies the student completed the step). Since 2026-11-28 the phone
// is asked FIRST so the shared registry can be checked: a student who
// already got their code on another platform is greeted immediately
// and never asked for their name.
// The screenshot step is kept intact as a backup (2026-12-16): it is
// OFF by default, so phone → name → code immediately, while the macro
// still stores the same row in the Sheet. Restore it at any time with
// /feature getcode_screenshot on. Read the flag directly (not through
// the 60s feature cache) so toggling it takes effect immediately.
async function getCodeScreenshotStepEnabled(env) {
  if (!env?.USERS) return false;
  const flags = (await storeCall(env, { op: "get", key: FEATURE_FLAGS_KEY })).value;
  return flags?.getcode_screenshot === true;
}
async function beginGetCodeFlow(env, chatId, userId) {
  const user = await getUser(env, userId);
  // Returning ACTIVATED user (2026-11-28): they already completed the
  // screenshot step — show the code directly, never re-ask for
  // name/phone. The stored name+code persist after the screenshot wait
  // clears (only the wait flag is ever cleared, never the record).
  if (user?.getcodeScreenshotName && user?.getcodeScreenshotCode && user?.getcodeActivated) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: `مرحباً ${user.getcodeScreenshotName}، الرقم الكودي الخاص بك هو ${user.getcodeScreenshotCode}` });
    return;
  }
  // A record exists but the student never activated. While the
  // screenshot step is hidden (the default since 2026-12-16), finish
  // the record immediately: mark it activated, write the shared
  // registry entry, and show the code — no screenshot is requested.
  // If the backup step is switched back on, the old behaviour below
  // resumes exactly: re-open the wait and re-send the notice + photo.
  if (user?.getcodeScreenshotName && user?.getcodeScreenshotCode) {
    if (!(await getCodeScreenshotStepEnabled(env))) {
      await saveUser(env, userId, { ...(user ?? {}), certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, getcodeActivated: true });
      await setCodeRegistryEntry(env, resolveGetCodeRegistryKey(user.getcodePhone ?? ""), user.getcodeScreenshotName, user.getcodeScreenshotCode);
      await telegram(env, "sendMessage", { chat_id: chatId, text: `مرحباً ${user.getcodeScreenshotName}، الرقم الكودي الخاص بك هو ${user.getcodeScreenshotCode}` });
      return;
    }
    await saveUser(env, userId, { ...(user ?? {}), certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: true });
    const reply = buildGetCodeReply(user.getcodeScreenshotName, user.getcodeScreenshotCode);
    await telegram(env, "sendMessage", { chat_id: chatId, text: reply, disable_web_page_preview: true });
    try {
      await telegram(env, "sendPhoto", { chat_id: chatId, photo: GET_CODE_EXAMPLE_PHOTO_URL });
    } catch {
      /* the text reply above already went out */
    }
    return;
  }
  // No local record: ask PHONE FIRST (2026-11-28, cross-platform sync).
  // A registry hit greets immediately — the name question is never asked.
  await saveUser(env, userId, { ...(user ?? {}), certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: "phone", getcodeName: undefined, getcodeScreenshotAwaiting: undefined });
  await telegram(env, "sendMessage", { chat_id: chatId, text: "📱 اكتب رقم موبايلك:" });
}
async function handleGetCodeStep(env, chatId, userId, text, user) {
  // Step "phone" (FIRST, since 2026-11-28): the registry is keyed by
  // the resolved registry key (canonical when the phone has one,
  // folded digits otherwise — ANY number syncs, 28 Nov 2026). A hit
  // greets immediately with the stored name+code (the student got
  // their code on another platform); a miss moves on to the name
  // question, and the folded phone is kept in the local record
  // (getcodePhone) for the macro call that follows. Only a too-short
  // phone (<4 digits) is re-asked.
  if (user?.getcodeStep === "phone") {
    const phone = normalizeGetCodePhone(text);
    if (!getCodePhoneValid(phone)) {
      await telegram(env, "sendMessage", { chat_id: chatId, text: "📱 رقم الموبايل لازم يكون ٤ أرقام على الأقل — اكتبه تاني:" });
      return;
    }
    const entry = await getCodeRegistryEntry(env, resolveGetCodeRegistryKey(phone));
    if (entry && entry.code) {
      // A registry hit means an ACTIVATED student (entries are written
      // only at activation, 2026-11-28) — greet immediately and mark
      // the local record activated too, so the next /getcode greets.
      await saveUser(env, userId, { ...(user ?? {}), getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, getcodeScreenshotName: entry.name, getcodeScreenshotCode: entry.code, getcodePhone: phone, getcodeActivated: true });
      await telegram(env, "sendMessage", { chat_id: chatId, text: `مرحباً ${entry.name}، الرقم الكودي الخاص بك هو ${entry.code}` });
      return;
    }
    await saveUser(env, userId, { ...(user ?? {}), getcodeStep: "name", getcodePhone: phone });
    await telegram(env, "sendMessage", { chat_id: chatId, text: "✏️ اكتب اسمك الثلاثي:" });
    return;
  }
  // Step "name": the phone is already known (from the phone step).
  // If it is missing or too short — e.g. a stale record — go back to
  // the phone question instead of guessing. A phone that does not
  // canonicalize still proceeds: the macro takes it as typed.
  const name = String(text ?? "").trim();
  if (!name) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "✏️ اكتب اسمك الثلاثي:" });
    return;
  }
  if (!getCodePhoneValid(user?.getcodePhone ?? "")) {
    await saveUser(env, userId, { ...(user ?? {}), getcodeStep: "phone", getcodeName: undefined });
    await telegram(env, "sendMessage", { chat_id: chatId, text: "📱 اكتب رقم موبايلك:" });
    return;
  }
  await saveUser(env, userId, { ...(user ?? {}), getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined });
  // The code feature lives in apps-script/Code.gs (generateAndStoreCode);
  // the bot calls the bot's own Apps Script web app URL (driveConfig —
  // the /setdrive URL or the APPS_SCRIPT_URL secret). Without a linked
  // URL there is nothing to call. The macro gets the phone as the
  // student typed it (folded to Western digits) — the Sheet keeps the
  // same form it always had, so the macro's per-phone dedup still
  // works; only the registry key is canonicalized.
  const drive = await driveConfig(env);
  const result = await getCodeFromMacro(name, user?.getcodePhone ?? "", drive?.url);
  if (result.code) {
    // The macro has already stored the same Sheet row as always.
    // Screenshot step hidden (default since 2026-12-16): activate now,
    // write the shared registry entry, and show the code immediately.
    // The full screenshot/OCR path below stays as a backup and returns
    // with /feature getcode_screenshot on.
    if (!(await getCodeScreenshotStepEnabled(env))) {
      await saveUser(env, userId, { ...(user ?? {}), getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, getcodeScreenshotName: name, getcodeScreenshotCode: result.code, getcodePhone: normalizeGetCodePhone(user?.getcodePhone ?? ""), getcodeActivated: true });
      await setCodeRegistryEntry(env, resolveGetCodeRegistryKey(user?.getcodePhone ?? ""), name, result.code);
      await telegram(env, "sendMessage", { chat_id: chatId, text: `مرحباً ${name}، الرقم الكودي الخاص بك هو ${result.code}` });
      return;
    }
    // Backup screenshot path: remember the session and open the
    // one-shot screenshot wait. getcodeActivated starts FALSE and the
    // registry entry is written only when the screenshot is accepted.
    await saveUser(env, userId, { ...(user ?? {}), getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: true, getcodeScreenshotName: name, getcodeScreenshotCode: result.code, getcodePhone: normalizeGetCodePhone(user?.getcodePhone ?? ""), getcodeActivated: false });
    const reply = buildGetCodeReply(name, result.code);
    // Two messages (2026-11-28, user correction — the captioned-photo
    // design is retired): the notice text as a plain text message
    // first, then the example screenshot as its own message UNDER the
    // text, with NO caption. There is no caption cap to respect and no
    // fallback shape — if the photo fails, the text already went out.
    await telegram(env, "sendMessage", { chat_id: chatId, text: reply, disable_web_page_preview: true });
    try {
      await telegram(env, "sendPhoto", { chat_id: chatId, photo: GET_CODE_EXAMPLE_PHOTO_URL });
    } catch {
      /* the text reply above already went out */
    }
    return;
  }
  // Apps Script did not return a usable code (no URL linked, or the
  // deployment is outdated and answers HTML instead of JSON). Fall back
  // to the registration instructions — the web form link — so the student
  // is never stuck; deploy a new version of Code.gs (Deploy → Manage
  // deployments → New version) and the direct flow works again.
  await telegram(env, "sendMessage", { chat_id: chatId, text: `⚠️ تعذّر إحضار الرقم الكودي مباشرة من البوت حاليًا.\n\n${LEARN_GET_CODE_TEXT}`, disable_web_page_preview: true });
}

// /resetcode — hidden admin-only (2026-11-28): the admin already has a
// stored get-code record, so /getcode only returns the returning-user
// greeting and he can never re-test the full flow. This clears the
// caller's own stored name+code (and any open get-code wait), so the
// next /getcode asks for phone, then name, and runs the full caption +
// screenshot + OCR path again. Same phone → same code (last 8 digits +
// 1234567); the reset re-opens the FLOW, it never mints a new code.
async function resetGetCodeRecord(env, chatId, userId) {
  const user = await getUser(env, userId);
  // Also delete the shared registry entry for the stored phone (when
  // the record has one): without it the reset would look broken, because
  // the next /getcode would find the registry entry and greet immediately
  // instead of re-running the flow. Old records have no phone — those
  // clear locally only, as before.
  const phone = resolveGetCodeRegistryKey(user?.getcodePhone ?? "");
  await saveUser(env, userId, { ...(user ?? {}), getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, getcodeScreenshotName: undefined, getcodeScreenshotCode: undefined, getcodePhone: undefined, getcodeActivated: undefined });
  if (phone) await deleteCodeRegistryEntry(env, phone);
  await telegram(env, "sendMessage", { chat_id: chatId, text: "تم مسح الرقم الكودي المسجّل — ابعت /getcode من الأول." });
}

// Screenshot OCR verification (2026-11-28): download the photo the
// student sent back (getFile + file download, same pattern as the voice
// handling) and OCR it (OCR.space, key from the OCR_SPACE_API_KEY
// secret — see verifyScreenshotOcr in src/getcode.js). No key, no file,
// a failed download, or any OCR problem → "skipped": the caller FAILS
// OPEN and activates as before, so a legit student is never stranded
// by the OCR service being down.
async function verifyGetCodeScreenshot(env, fileId, code) {
  const apiKey = String(env?.OCR_SPACE_API_KEY ?? "").trim();
  if (!apiKey || !fileId) return "skipped";
  try {
    const info = await telegram(env, "getFile", { file_id: fileId });
    const filePath = info?.ok ? info.result?.file_path : null;
    if (!filePath) return "skipped";
    const response = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return "skipped";
    const bytes = new Uint8Array(await response.arrayBuffer());
    return (await verifyScreenshotOcr(bytes, code, apiKey, undefined)).verdict;
  } catch {
    return "skipped";
  }
}
async function runMenuCommand(env, chatId, userId, command) {
  if (command === "/quiz") { await beginQuiz(env, chatId); return; }
  if (command === "/help") { await sendHelp(env, chatId); return; }
  if (command === "/dailyquiz") { await beginQuizV2(env, chatId, dailyQuizType()); return; }
  if (command === "/learnhere" || command === "/menu") { await sendRootMenus(env, chatId, chatId); return; }
  if (command === "/search") { await beginSearchMode(env, chatId, userId); return; }
  if (command === "/cert1") { await beginCertFlow(env, chatId, userId, "0"); return; }
  if (command === "/cert2") { await beginCertFlow(env, chatId, userId, "1"); return; }
  if (command === "/finalexam1") { await telegram(env, "sendMessage", { chat_id: chatId, text: FINAL_EXAM_L1_TEXT }); return; }
  if (command === "/finalexam2") { await telegram(env, "sendMessage", { chat_id: chatId, text: FINAL_EXAM_L2_TEXT }); return; }
  if (command === "/getcode") { await beginGetCodeFlow(env, chatId, userId); return; }
  if (command === "/random") {
    const index = Math.floor(Math.random() * records.length);
    await sendRecord(env, chatId, index, -1, "");
    return;
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text: "⚠️ هذا الأمر غير متوفر حاليًا." });
}
// Lesson items on demand (user 2026-11-28): the lesson tap sends only
// the video; the oral paper, the exam link, the L2 summary photo and
// the L2 exercise text arrive from their own reply-keyboard buttons,
// using the exact manifest labels.
const LESSON_ORAL_BUTTON = "🗣 الشفوي";
const LESSON_EXAM_BUTTON = "📝 الامتحان الإلكتروني";
const LESSON_SUMMARY_BUTTON = "🖼 ملخص الدرس";
const LESSON_EXERCISE_BUTTON = "📝 التدريب";

// One send step of a lesson plan (video/photo/text/url), with the same
// failure handling the lesson loop always had: the user gets the generic
// message, the admin also gets Telegram's real reason.
async function sendLessonPlanStep(env, chatId, userId, step, attachKeyboard) {
  if (step.kind === "video" || step.kind === "photo") {
    const method = step.kind === "video" ? "sendVideo" : "sendPhoto";
    const res = await telegram(env, method, { chat_id: chatId, [step.kind]: step.fileId, caption: step.caption, ...(attachKeyboard ? { reply_markup: attachKeyboard } : {}) });
    if (!res?.ok) {
      await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ تعذّر إرسال هذا المحتوى حاليًا. جرّب لاحقًا أو أبلغ الإدارة.", ...(attachKeyboard ? { reply_markup: attachKeyboard } : {}) });
      if (isAdmin(env, userId)) {
        await telegram(env, "sendMessage", { chat_id: chatId, text: `🛠 سبب الرفض من تيليجرام: ${res?.description ?? `خطأ ${res?.error_code ?? "غير معروف"}`}` });
      }
    }
    return;
  }
  if (step.kind === "text") {
    // sendMenuMessage drops a remove_keyboard markup (it only keeps
    // markups with rows), so a remove_keyboard fallback goes direct.
    if (attachKeyboard?.remove_keyboard) await telegram(env, "sendMessage", { chat_id: chatId, text: step.text, reply_markup: attachKeyboard });
    else await sendMenuMessage(env, chatId, step.text, attachKeyboard);
    return;
  }
  if (step.kind === "url") {
    // The exam link goes as plain text (phrase + link in one message) so
    // the user taps it freely — not as an inline button. No link preview,
    // so the message stays exactly the phrase and the link.
    await telegram(env, "sendMessage", { chat_id: chatId, text: `${step.label}: ${step.url}`, disable_web_page_preview: true, ...(attachKeyboard ? { reply_markup: attachKeyboard } : {}) });
  }
}

// The keyboard shown with a lesson (user 2026-11-28, REVERSING the
// 2026-11-23 rule): ONLY this lesson's keyboard — the small nav
// (Previous/Next + Back/Home) plus the on-demand item buttons and
// (admin only) the oral-record button. The lesson list HIDES while a
// lesson plays, so the user sees just this lesson's buttons; "🔙 رجوع"
// brings the level menu (the lesson list) back. No inline, ever.
// Siblings come from the stored level menu's lesson buttons, in order.
async function lessonKeyboards(env, userId, lesson) {
  const lessonId = lesson.id;
  const levelMenuId = (LEARN_LEVELS.find((l) => l.lessons.some((x) => x.id === lessonId)) ?? {}).id ?? "m_learn_l1";
  const storedMenus = await loadMenus(env);
  const levelMenu = findMenu(storedMenus, levelMenuId);
  const lessonButtons = (levelMenu?.buttons ?? []).filter((b) => b.kind === "lesson");
  const currentIndex = lessonButtons.findIndex((b) => b.lessonId === lessonId);
  const prevButton = currentIndex > 0 ? lessonButtons[currentIndex - 1] : null;
  const nextButton = currentIndex >= 0 && currentIndex < lessonButtons.length - 1 ? lessonButtons[currentIndex + 1] : null;
  const stepRow = [];
  if (prevButton) stepRow.push({ text: "⏮ السابق" });
  if (nextButton) stepRow.push({ text: "التالي ⏭" });
  const navRows = [];
  if (stepRow.length) navRows.push(stepRow);
  navRows.push([{ text: "🔙 رجوع" }, { text: "🏠 الرئيسية" }]);
  // On-demand item buttons (user 2026-11-28): one row with the buttons
  // for the items this lesson actually has — shown to everyone, unlike
  // the admin-only record button below.
  const itemButtons = [];
  if (lessonHasOral(lesson)) itemButtons.push({ text: LESSON_ORAL_BUTTON });
  if (lesson.items.some((item) => item?.key === "exam")) itemButtons.push({ text: LESSON_EXAM_BUTTON });
  if (lesson.items.some((item) => item?.key === "summary")) itemButtons.push({ text: LESSON_SUMMARY_BUTTON });
  if (lesson.items.some((item) => item?.key === "exercise")) itemButtons.push({ text: LESSON_EXERCISE_BUTTON });
  if (itemButtons.length) navRows.push(itemButtons);
  // Oral quiz (اختبار الشفوي, 2026-11-29): any lesson with quiz data
  // (the bundled trial lesson, or one the admin built with /addquiz)
  // gets the button — open to all students (30 Nov 2026, user order).
  if (await quizHasData((payload) => storeCall(env, payload), lesson.id)) navRows.push([{ text: ORAL_QUIZ_BUTTON }]);
  const lessonKeyboard = { keyboard: navRows, resize_keyboard: true };
  return { lessonKeyboard };
}

// ---- Oral quiz (اختبار الشفوي, 2026-11-29) --------------------------------
// Open to all students since 30 Nov 2026 (was an admin-only trial).
// SINGLE-VOICE design (user order
// 2026-11-29): each word is ONE voice ("واحد …، اتنين …، تلاتة …" in a
// single file) + a quiz poll whose correct answer is the recording's
// fixed correctSlot — no shuffling — then the student records the word.
// 1 mark for the poll + 1 for a valid recording. Words come from
// loadQuizLesson(): the DO record the admin built with /addquiz only —
// the old 3-file bundle is obsolete and is never served.
async function sendQuizWord(env, chatId, userId, attempt, wordIndex, marks, lesson) {
  const words = lesson.words;
  const entry = words[wordIndex];
  if (!entry) return;
  // Fetch the single voice first: if it is missing, abort the word
  // before sending anything, so the student never sees a poll with no
  // voice before it.
  const audio = await fetchQuizAudio((payload) => storeCall(env, payload), entry);
  if (!audio) {
    const failedUser = await getUser(env, userId);
    await saveUser(env, userId, { ...(failedUser ?? {}), oralQuiz: undefined });
    await telegram(env, "sendMessage", { chat_id: chatId, text: "⚠️ صوت الكلمة دي مش جاهز دلوقتي — جرّب تاني." });
    return;
  }
  // One voice message (no caption — the numbers are spoken inside the
  // recording), then the quiz poll.
  const sent = await sendPreparedVoice(env, chatId, null, Promise.resolve({ audio, human: true }), -1, "", "");
  if (!sent?.ok) {
    const failedUser = await getUser(env, userId);
    await saveUser(env, userId, { ...(failedUser ?? {}), oralQuiz: undefined });
    await telegram(env, "sendMessage", { chat_id: chatId, text: "⚠️ ما قدرتش أبعت الصوت — جرّب تاني." });
    return;
  }
  const poll = await telegram(env, "sendPoll", buildQuizPollPayload(chatId, entry.word, entry.correctSlot));
  // Telegram's sendPoll returns a Message: the poll id lives at
  // result.poll.id, NOT result.id (a Message has message_id, not id).
  // Reading result.id gives null, the state is cleared, and the vote is
  // then silently ignored — the 29 Nov live bug (fixed 05:06).
  const pollId = poll?.result?.poll?.id ?? null;
  const pollMessageId = poll?.result?.message_id ?? null;
  if (!pollId) {
    const failedUser = await getUser(env, userId);
    await saveUser(env, userId, { ...(failedUser ?? {}), oralQuiz: undefined });
    await telegram(env, "sendMessage", { chat_id: chatId, text: "⚠️ الاستبيان ما اتبعتش — جرّب تاني." });
    return;
  }
  const stateUser = await getUser(env, userId);
  await saveUser(env, userId, { ...(stateUser ?? {}), oralQuiz: newQuizState({ lessonId: lesson.lessonId, attempt, wordIndex, correctSlot: entry.correctSlot, pollId, pollMessageId, awaiting: "poll", marks }) });
}

// Shafawy grade post for one quiz step (2026-11-29, per-word posting):
// fire-and-forget — the Sheet write must never delay or block the
// student's reply. In tests (no ctx.waitUntil) inBackground awaits the
// work, so the POST is observable there; in production it rides
// ctx.waitUntil. The diagnostic record (oral:shafawy-last-post:<userId>)
// is updated on every post, read by the temporary /__shafawy-debug
// endpoint. A missing record means the POST never ran.
async function queueQuizShafawyPost(env, ctx, quizUser, message, lesson, score, total, userId) {
  await inBackground(ctx, (async () => {
    try {
      const identity = await resolveShafawyIdentity(env, quizUser, message);
      const grade = buildShafawyGrade({ ...identity, lessonTitle: lesson.lessonTitle, score, total, platform: "تلجرام" });
      const sheetPost = await postShafawyGrade(env.SHAFAWY_SHEET_URL, env.SHAFAWY_SHEET_SECRET, grade);
      if (!sheetPost.ok) console.error("Shafawy grade post failed", sheetPost.error, "user", userId, "lesson", lesson.lessonTitle);
      try {
        await storeCall(env, { op: "put", key: `oral:shafawy-last-post:${userId}`, value: { at: new Date().toISOString(), ok: sheetPost.ok, error: sheetPost.error ?? null, row: sheetPost.row ?? null, lesson: lesson.lessonTitle } });
      } catch { /* diagnostic only */ }
    } catch { /* the Sheet write never fails the quiz */ }
  })());
}

async function startOralQuiz(env, chatId, userId, lessonId = null) {
  const user = await getUser(env, userId);
  const store = (payload) => storeCall(env, payload);
  // Resolve the lesson: explicit → last opened lesson with quiz data →
  // the trial lesson. No data anywhere → the no-lesson text.
  let resolvedId = lessonId;
  if (!resolvedId && user?.lastLessonId && await quizHasData(store, user.lastLessonId)) resolvedId = user.lastLessonId;
  if (!resolvedId && await quizHasData(store, ORAL_QUIZ_LESSON_ID)) resolvedId = ORAL_QUIZ_LESSON_ID;
  const lesson = resolvedId ? await loadQuizLesson(store, resolvedId) : null;
  if (!lesson || !lesson.words.length) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: ORAL_QUIZ_NO_LESSON_TEXT });
    return;
  }
  // Shared cross-bot state (2026-11-29, keyed by the student's CODE):
  // gate order — (1) shared COMPLETED → block (admin exempt); (2)
  // shared IN-PROGRESS → resume after the last solved word; (3) local
  // per-platform in-progress → resume; (4) fresh. A student with no
  // code has no shared state — local only. The admin is exempt from the
  // COMPLETED gate only; in-progress resumes for everyone, admin included.
  const code = (await resolveShafawyIdentity(env, user, null))?.code ?? "";
  const previous = user?.oralQuiz;
  let resume = null;
  if (code) {
    const shared = await getSharedQuizState(store, code, resolvedId);
    if (shared.done && !isAdmin(env, userId)) {
      await telegram(env, "sendMessage", { chat_id: chatId, text: quizAlreadyDoneText(lesson.lessonTitle, shared.done.score, shared.done.total) });
      return;
    }
    if (shared.progress && shared.progress.wordIndex > 0 && shared.progress.wordIndex < lesson.words.length) {
      resume = { wordIndex: shared.progress.wordIndex, marks: shared.progress.marks ?? [] };
    }
  }
  // One attempt per lesson (2026-11-29, per-platform): a student who
  // already finished a lesson's quiz cannot retake it — the saved grade
  // stands. The admin is exempt (testing). An abandoned attempt (no
  // saved result) does not block re-entry. The quiz opened to all
  // students 30 Nov 2026, so this gate now fires for them.
  if (!isAdmin(env, userId)) {
    const done = await quizLessonCompleted(store, userId, resolvedId);
    if (done) {
      await telegram(env, "sendMessage", { chat_id: chatId, text: quizAlreadyDoneText(lesson.lessonTitle, done.score, done.total) });
      return;
    }
  }
  if (!resume && previous?.lessonId === resolvedId && (previous.wordIndex ?? 0) > 0 && previous.wordIndex < lesson.words.length) {
    resume = { wordIndex: previous.wordIndex, marks: previous.marks ?? [] };
  }
  const attempt = resume ? (previous?.attempt ?? 1) : (previous?.attempt ?? 0) + 1;
  // Starting the quiz ends any other wait (cert/get-code/name/translate,
  // the quiz builder, and the dictionary-word recording
  // flows): the incoming voices belong to the quiz alone.
  await saveUser(env, userId, { ...(user ?? {}), certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeScreenshotAwaiting: undefined, copticNameAwaiting: undefined, translateAwaiting: undefined, voiceRec: undefined, voicePick: undefined, adminFlow: undefined, oralQuiz: undefined, oralQuizBuild: undefined, oralQuizEdit: undefined });
  // Stop the previous attempt's poll so a stale open poll cannot be voted
  // on after the quiz restarted (best effort — a failed stop is harmless).
  if (previous?.pollMessageId) await telegram(env, "stopPoll", { chat_id: chatId, message_id: previous.pollMessageId }).catch(() => null);
  if (resume) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: quizResumeText(lesson.lessonTitle, resume.wordIndex) });
    await sendQuizWord(env, chatId, userId, attempt, resume.wordIndex, resume.marks, lesson);
    return;
  }
  await sendQuizWord(env, chatId, userId, attempt, 0, [], lesson);
}

// A quiz-poll vote: record the poll mark (1 when the pick matches the
// recording's fixed correctSlot) and move the word to the recording step.
async function handleOralQuizPollAnswer(env, pollAnswer) {
  const userId = pollAnswer?.user?.id;
  const pollId = pollAnswer?.poll_id;
  if (!userId || !pollId) return;
  const user = await getUser(env, userId);
  const quiz = user?.oralQuiz;
  if (!quiz || quiz.awaiting !== "poll" || quiz.pollId !== pollId) return;
  const lesson = await loadQuizLesson((payload) => storeCall(env, payload), quiz.lessonId);
  const entry = lesson.words[quiz.wordIndex];
  if (!entry) {
    await saveUser(env, userId, { ...user, oralQuiz: undefined });
    return;
  }
  const correctSlot = quiz.correctSlot ?? quiz.correctPos ?? entry.correctSlot;
  const chosen = pollAnswer.option_ids?.[0];
  const pollMark = chosen === correctSlot ? 1 : 0;
  const marks = [...(quiz.marks ?? [])];
  marks[quiz.wordIndex] = { poll: pollMark, record: 0 };
  await saveUser(env, userId, { ...user, oralQuiz: { ...quiz, awaiting: "record", marks } });
  await telegram(env, "sendMessage", { chat_id: userId, text: quizPollFeedbackText(entry.word, chosen, correctSlot) });
}

// One tap on a lesson button sends the lesson's VIDEO only (user
// 2026-11-28): the oral paper, the exam link, the summary photo and
// the exercise text are no longer auto-sent — they arrive on demand
// from the "🗣 الشفوي" / "📝 الامتحان الإلكتروني" / "🖼 ملخص الدرس" /
// "📝 التدريب" buttons under the lesson. If a lesson somehow has no
// video step, the whole plan is sent instead (its items), rather than
// nothing.
async function sendLearnLesson(env, chatId, userId, lessonId, reactMessageId = undefined) {
  const lesson = findLearnLesson(lessonId);
  if (!lesson) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "الدرس غير موجود (ربما حُذف). أرسل /learnhere لعرض القوائم الحالية." });
    return;
  }
  const state = await loadImportState(env);
  const plan = learnLessonSendPlan(lesson, state);
  if (!plan) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "⚠️ هذا الدرس ليس جاهزًا بعد — جرّب لاحقًا أو أبلغ الإدارة." });
    return;
  }
  const { lessonKeyboard } = await lessonKeyboards(env, userId, lesson);
  // Remember the lesson so the nav keyboard's Previous/Next taps (plain
  // text) can find the sibling in the next update.
  const lessonUser = await getUser(env, userId);
  await saveUser(env, userId, { ...(lessonUser ?? {}), lastLessonId: lessonId });
  const videoSteps = plan.filter((step) => step.kind === "video");
  const stepsToSend = videoSteps.length ? videoSteps : plan;
  for (let i = 0; i < stepsToSend.length; i++) {
    const step = stepsToSend[i];
    const isLast = i === stepsToSend.length - 1;
    // The lesson list hides while a lesson plays (user 2026-11-28,
    // reversing the 2026-11-23 rule): only this lesson's keyboard —
    // its item buttons + small nav — is attached to the FIRST and
    // LAST video steps, so the user sees just this lesson's buttons.
    // "🔙 رجوع" brings the level menu (the lesson list) back.
    const attachKeyboard = (i === 0 || isLast) ? lessonKeyboard : undefined;
    await sendLessonPlanStep(env, chatId, userId, step, attachKeyboard);
  }
  // No reaction here: reactions are dictionary-only (user 2026-11-28,
  // reversing the 2026-11-25 rule that reacted ❤️ on lesson taps).
  // Only reached when the lesson sent (the not-ready / missing branches
  // above return before this).
}
async function handleMenuButton(env, callback) {
  const chatId = callback.message?.chat?.id;
  if (!chatId) return;
  const plain = callback.id === PLAIN_CALLBACK;
  const parts = String(callback.data ?? "").split("|");
  const menuId = parts[2] ?? "";
  const buttonId = parts[3] ?? "";
  const userId = callback.from?.id;
  const stored = await loadMenus(env);
  const menu = findMenu(stored, menuId);
  const button = findButton(menu, buttonId);
  if (!button) {
    const text = "الزر غير موجود (ربما حُذف). أرسل /learnhere لعرض القوائم الحالية.";
    if (plain) await telegram(env, "sendMessage", { chat_id: chatId, text });
    else await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text, show_alert: true });
    return;
  }
  // A reply-keyboard tap arrives as a synthesized PLAIN_CALLBACK carrying
  // the user's message id (see followMenuHit); a real callback query has
  // none, so buttons tapped from old inline keyboards never react.
  const reactMessageId = callback.reactMessageId ?? undefined;
  if (button.adminOnly && !isAdmin(env, userId)) {
    const text = "⛔ هذا الزر للأدمن فقط.";
    if (plain) await telegram(env, "sendMessage", { chat_id: chatId, text });
    else await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text, show_alert: true });
    return;
  }
  // A popup answers with its own alert below, so the blank acknowledgement
  // above would be a wasted request (and the alert would then be rejected).
  if (!plain && button.kind !== "popup") await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
  if (button.kind === "lesson") { await sendLearnLesson(env, chatId, userId, button.lessonId, reactMessageId); return; }
  if (button.kind === "popup") {
    if (plain) await sendMenuMessage(env, chatId, `⚠️ ${button.text ?? ""}`);
    else await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: button.text ?? "", show_alert: true });
    return;
  }
  if (button.kind === "text") {
    // Button text is admin-entered and may contain bad HTML; sendMenuMessage
    // retries as plain text instead of dying silently.
    await sendMenuMessage(env, chatId, button.text ?? "");
    return;
  }
  if (button.kind === "submenu") {
    // No inline, ever (user 2026-11-13): submenus open as reply
    // keyboards, whether tapped as text or from an old inline button.
    await openReplyMenu(env, chatId, userId, button.targetMenuId);
    return;
  }
  if (button.kind === "command") { await runMenuCommand(env, chatId, String(userId ?? chatId), button.command); return; }
  if (button.kind === "url") {
    // Reply keyboards cannot open URLs directly. Send the form link as a
    // normal message instead of falling through to the old inline-only path.
    await telegram(env, "sendMessage", { chat_id: chatId, text: `${button.label}\n${button.url}`, disable_web_page_preview: false });
    return;
  }
  if (button.kind === "photo" || button.kind === "video" || button.kind === "audio" || button.kind === "document") {
    const method = button.kind === "photo" ? "sendPhoto" : button.kind === "video" ? "sendVideo" : button.kind === "audio" ? "sendAudio" : "sendDocument";
    const key = button.kind === "photo" ? "photo" : button.kind === "video" ? "video" : button.kind === "audio" ? "audio" : "document";
    const caption = String(button.text ?? "").trim() ? button.text : button.label;
    const res = await telegram(env, method, { chat_id: chatId, [key]: button.fileId, ...(caption ? { caption } : {}) });
    if (!res?.ok) {
      await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ تعذّر إرسال هذا المحتوى حاليًا. جرّب لاحقًا أو أبلغ الإدارة." });
      // Video-send fix (2026-11-05): a normal user keeps the generic text,
      // but an admin also sees Telegram's real reason (e.g. "wrong file
      // identifier" when a video button holds a document/photo file_id),
      // so a broken button can be diagnosed instead of failing silently.
      if (isAdmin(env, userId)) {
        await telegram(env, "sendMessage", { chat_id: chatId, text: `🛠 سبب الرفض من تيليجرام: ${res?.description ?? `خطأ ${res?.error_code ?? "غير معروف"}`}` });
      }
    }
    return;
  }
}
// v2 quiz state reuses the existing quizState map shape: {correct, options, at, type}
async function userFavorites(env, userId) { const user = await getUser(env, String(userId)); return Array.isArray(user?.favs) ? user.favs.slice(0, 50) : []; }
async function addFavorite(env, userId, entry) {
  const user = await getUser(env, String(userId)) ?? {};
  const favs = Array.isArray(user.favs) ? user.favs : [];
  if (favs.some((f) => normalize(f.word) === normalize(entry.word))) return false;
  favs.push({ word: String(entry.word).slice(0, 60), meaning: String(entry.meaning ?? "").slice(0, 60), at: new Date().toISOString() });
  await saveUser(env, String(userId), { ...user, favs: favs.slice(-50) });
  return true;
}
async function removeFavorite(env, userId, word) {
  const user = await getUser(env, String(userId)) ?? {};
  const favs = (Array.isArray(user.favs) ? user.favs : []).filter((f) => normalize(f.word) !== normalize(word));
  await saveUser(env, String(userId), { ...user, favs });
  return favs.length < (user.favs?.length ?? 0);
}
async function sendMyStats(env, chatId, userId, name) {
  const [scores, history] = await Promise.all([
    env.USERS ? storeCall(env, { op: "get", key: "gamify:scores" }).then((r) => r.value ?? {}).catch(() => ({})) : Promise.resolve({}),
    getUserHistory(env, userId),
  ]);
  const entry = scores[String(userId)] ?? {};
  const todayCount = searchCounts.get(`${userId}:${utcDay()}`)?.count ?? 0;
  const favs = await userFavorites(env, userId);
  const lines = [
    `📊 <b>إحصاءاتك يا ${escapeHtml(name)}</b>`,
    `🏆 نقاطك: <b>${Number(entry.points ?? 0).toLocaleString("en-US")}</b>`,
    `🔥 أطول سلسلة: ${Number(entry.streak ?? 0)} يومًا`,
    `🔎 عمليات بحث اليوم: ${todayCount}`,
    `🕘 آخر ${history.length} بحث مخزّن (/recent لعرضها)`,
    `⭐ كلماتك المفضلة: ${favs.length} (/myfav لعرضها)`,
  ];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
}

// ---- Batch 6: group rules, warnings, temp bans, word info, search count ----
const RULES_KEY = "group:rules";
const rulesCache = { value: null, at: 0 };
async function rulesText(env) { const v = await cachedDoGet(env, RULES_KEY, rulesCache, ""); return typeof v === "string" ? v : ""; }
async function setRulesText(env, text) { if (env.USERS) await storeCall(env, { op: "put", key: RULES_KEY, value: String(text ?? "").slice(0, 1500) }); invalidateCache(rulesCache); }
async function userWarns(env, userId) { const user = await getUser(env, String(userId)); return Array.isArray(user?.warns) ? user.warns : []; }
async function addWarn(env, userId, reason) {
  const user = (await getUser(env, String(userId))) ?? {};
  const warns = Array.isArray(user.warns) ? user.warns : [];
  warns.push({ at: new Date().toISOString(), reason: String(reason ?? "").slice(0, 120) });
  await saveUser(env, String(userId), { ...user, warns });
  return warns.length;
}
async function resetWarns(env, userId) { const user = (await getUser(env, String(userId))) ?? {}; await saveUser(env, String(userId), { ...user, warns: [] }); }
const WARN_AUTOban = 3;
// Temp bans: an expiry timestamp inside the ban entry; isBanned clears expired bans lazily.
async function tempBanUser(env, userId, hours, reason = "") {
  await banUser(env, userId, reason || `حظر مؤقت ${hours} ساعة`);
  const set = await bannedSet(env);
  const entry = set[String(userId)];
  if (entry) {
    entry.until = new Date(Date.now() + hours * 3600000).toISOString();
    if (env.USERS) await storeCall(env, { op: "put", key: "bans:list", value: set });
    invalidateCache(bansCache);
  }
}
async function wordSearchCount(env, word) {
  const key = normalize(String(word)).slice(0, 80);
  const persisted = env.USERS ? ((await storeCall(env, { op: "get", key: "analytics:snapshot" })).value ?? {}) : {};
  const total = new Map(persisted.topWords ?? []).get(key) ?? 0;
  return Number(total) + (analyticsState.topWords.get(key) ?? 0);
}
async function sendWordInfo(env, chatId, query) {
  const matches = await findMatches(query, env);
  if (!matches.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ لم أجد هذه الكلمة في القاموس." }); return; }
  const idx = matches[0];
  const record = records[idx];
  const voiceIds = env.USERS ? new Set((await storeCall(env, { op: "voiceIds" })).ids ?? []) : new Set();
  const fields = Object.entries(record).filter(([k, v]) => k !== "_deleted" && String(v ?? "").trim()).slice(0, 15)
    .map(([k, v]) => `• <b>${escapeHtml(k)}:</b> ${escapeHtml(String(v).slice(0, 120))}`);
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: [`🔍 <b>معلومات الكلمة</b> (صف ${idx + 2})`, `🔊 صوت مسجل: ${voiceIds.has(Number(record.id)) ? "نعم ✅" : "لا ❌"}`, "", ...fields].join("\n").slice(0, 3800),
    parse_mode: "HTML",
  });
}

// ---- Word of the day ----
async function wordOfTheDayConfig(env) { return await cachedDoGet(env, "wod:config", wodCache, null); }
async function setWordOfTheDay(env, value) {
  if (env.USERS) await storeCall(env, { op: "put", key: "wod:config", value });
  invalidateCache(wodCache);
}
// Sends the configured word once per UTC day, then marks the day as sent.
async function sendWordOfTheDay(env, chatId, config, reactMessageId = undefined) {
  const matches = await findMatches(config.word, env);
  if (matches[0] == null) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: `⚠️ كلمة اليوم «${escapeHtml(String(config.word).slice(0, 60))}» غير موجودة في القاموس. اضبطها بـ /setwod <كلمة>.`, parse_mode: "HTML" });
    return;
  }
  await setWordOfTheDay(env, { ...config, lastSent: utcDay() });
  await sendRecord(env, chatId, matches[0], -1, "", reactMessageId);
}
async function autoWordOfTheDay(env, chatId, ctx) {
  try {
    const config = await wordOfTheDayConfig(env);
    if (!config?.word || !config?.chatId || Number(config.chatId) !== Number(chatId)) return;
    if (!await featureEnabled(env, "wod")) return;
    if (config.lastSent === utcDay()) return;
    await sendWordOfTheDay(env, chatId, config);
  } catch (error) {
    console.error("Word of the day auto-post failed", error instanceof Error ? error.message : "unknown error");
  }
}

// ---- Keyword auto-replies ----
async function autoReplies(env) { const v = await cachedDoGet(env, AUTO_REPLY_KEY, autoReplyCache, []); return Array.isArray(v) ? v : []; }
async function setAutoReplies(env, list) { if (env.USERS) await storeCall(env, { op: "put", key: AUTO_REPLY_KEY, value: list.slice(-50) }); invalidateCache(autoReplyCache); }

// ---- Daily search limit (0 = unlimited) ----
async function dailySearchLimit(env) { const v = await cachedDoGet(env, SEARCH_LIMIT_KEY, searchLimitCache, 0); return Number(v) > 0 ? Number(v) : 0; }
async function setDailySearchLimit(env, max) { if (env.USERS) await storeCall(env, { op: "put", key: SEARCH_LIMIT_KEY, value: Number(max) }); invalidateCache(searchLimitCache); }
function bumpSearchCount(userId) {
  const day = utcDay();
  const key = `${userId}:${day}`;
  const current = searchCounts.get(key);
  if (current?.day === day) { current.count += 1; return current.count; }
  searchCounts.set(key, { day, count: 1 });
  if (searchCounts.size > 20000) for (const [k, v] of searchCounts) if (v.day !== day) searchCounts.delete(k);
  return 1;
}

// ---- Usage alerts ----
async function alertsConfig(env) { const v = await cachedDoGet(env, ALERTS_KEY, alertsCache, null); return v && typeof v === "object" ? v : { threshold: 0 }; }
async function setAlertsConfig(env, value) { if (env.USERS) await storeCall(env, { op: "put", key: ALERTS_KEY, value }); invalidateCache(alertsCache); }
async function maybeAlertUsage(env) {
  try {
    const config = await alertsConfig(env);
    const threshold = Number(config?.threshold ?? 0);
    if (!env.USERS || threshold <= 0 || config?.lastAlertDay === utcDay()) return;
    const report = await storeCall(env, { op: "usageReport", limit: 1 });
    const count = Number(report.days?.find((d) => d.day === utcDay())?.count ?? 0);
    if (count < threshold) return;
    await setAlertsConfig(env, { ...config, lastAlertDay: utcDay() });
    await notifyAdmins(env, `🚨 <b>تنبيه استخدام</b>\nالطلبات اليوم: <b>${Number(count).toLocaleString("en-US")}</b>\nالحد المضبوط: ${Number(threshold).toLocaleString("en-US")}`);
  } catch (error) {
    console.error("Usage alert failed", error instanceof Error ? error.message : "unknown error");
  }
}

// ---- Broadcast templates ----
async function broadcastTemplates(env) { const v = await cachedDoGet(env, TEMPLATES_KEY, templatesCache, {}); return v && typeof v === "object" ? v : {}; }
async function saveBroadcastTemplate(env, name, entry) {
  const all = await broadcastTemplates(env);
  all[String(name).slice(0, 40)] = entry;
  if (env.USERS) await storeCall(env, { op: "put", key: TEMPLATES_KEY, value: all });
  invalidateCache(templatesCache);
}

// ---- Broadcast opt-out (user choice, honored by every broadcast start) ----
async function optOutList(env) { const v = await cachedDoGet(env, OPTOUT_KEY, optOutCache, []); return Array.isArray(v) ? v.map(String) : []; }
async function setOptOut(env, userId, optedOut) {
  const list = await optOutList(env);
  const sid = String(userId);
  const next = optedOut ? [...new Set([...list, sid])] : list.filter((x) => x !== sid);
  if (env.USERS) await storeCall(env, { op: "put", key: OPTOUT_KEY, value: next });
  invalidateCache(optOutCache);
}

// ---- Per-admin private notes ----
async function adminNotes(env) { const v = await cachedDoGet(env, NOTES_KEY, notesCache, {}); return v && typeof v === "object" ? v : {}; }
async function setAdminNote(env, userId, note) {
  const all = await adminNotes(env);
  const sid = String(userId);
  if (note) all[sid] = { note: String(note).slice(0, 500), at: new Date().toISOString() };
  else delete all[sid];
  if (env.USERS) await storeCall(env, { op: "put", key: NOTES_KEY, value: all });
  invalidateCache(notesCache);
}

function formatUptime(ms) {
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  return days > 0 ? `${days}ي ${hours}س ${minutes}د` : hours > 0 ? `${hours}س ${minutes}د` : `${minutes}د`;
}

// ---- Health check ----
async function sendHealthCheck(env, chatId) {
  const t0 = Date.now();
  const [me, hook, stats] = await Promise.all([
    telegram(env, "getMe", {}),
    telegram(env, "getWebhookInfo", {}),
    env.USERS ? storeCall(env, { op: "adminStats" }).catch(() => null) : Promise.resolve(null),
  ]);
  const info = hook?.result ?? {};
  const lines = [
    "❤️ <b>فحص صحة البوت</b>",
    `🕒 زمن الاستجابة: <b>${Date.now() - t0}ms</b>`,
    `🤖 الاتصال بـ Telegram: ${me?.ok ? "✅ سليم" : "❌ فشل"}`,
    `🔗 الويب هوك: ${info.url ? "مضبوط ✅" : "غير مضبوط ❌"}`,
    `📥 تحديثات معلّقة: ${Number(info.pending_update_count ?? 0)}`,
    `⚠️ آخر خطأ ويب هوك: ${info.last_error_message ? escapeHtml(info.last_error_message) : "لا يوجد"}`,
    `📚 سجلات القاموس: ${records.length.toLocaleString("en-US")}`,
    `💾 التخزين: ${stats ? "✅ يستجيب" : "❌ غير متاح"}`,
    `⏱ مدة تشغيل هذه النسخة: ${formatUptime(Date.now() - BOT_STARTED_AT)}`,
  ];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
}

// ---- Contact admin (user) + admin reply ----
async function deliverContactMessage(env, message, userId, body) {
  const last = contactCooldown.get(String(userId)) ?? 0;
  if (Date.now() - last < 60000) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⏳ أرسلت رسالة للتو. انتظر دقيقة قبل رسالة أخرى." }); return false; }
  contactCooldown.set(String(userId), Date.now());
  if (contactCooldown.size > 5000) contactCooldown.clear();
  const text = [
    "📬 <b>رسالة من مستخدم</b>",
    `👤 ${escapeHtml(displayName(message.from))}${message.from?.username ? ` (@${escapeHtml(message.from.username)})` : ""}`,
    `🆔 <code>${escapeHtml(String(userId))}</code>`,
    `💬 ${escapeHtml(String(body).slice(0, 1000))}`,
  ].join("\n");
  const replyMarkup = { inline_keyboard: [[{ text: "↩️ رد سريع على هذا المستخدم", callback_data: `replyto|${userId}` }]] };
  for (const id of adminIds(env)) {
    await telegram(env, "sendMessage", { chat_id: id, text, parse_mode: "HTML", reply_markup: replyMarkup }).catch(() => null);
  }
  await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ وصلت رسالتك إلى المشرفين، سيتم الرد عليك قريبًا." });
  return true;
}
async function handleContactAdmin(env, message, userId, text) {
  if (!await featureEnabled(env, "contact")) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "📭 خاصية التواصل مع الأدمن معطلة حاليًا." }); return; }
  const body = text.slice("/contact".length).trim();
  if (!body) {
    const user = (await getUser(env, userId)) ?? {};
    await saveUser(env, userId, { ...user, awaitingContact: true });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ اكتب رسالتك الآن وستصل إلى إدارة البوت مباشرة. (/cancel للإلغاء)" });
    return;
  }
  await deliverContactMessage(env, message, userId, body);
}
async function sendReplyToUser(env, adminChatId, target, replyText) {
  const result = await telegram(env, "sendMessage", { chat_id: Number(target), text: `📬 رسالة من إدارة البوت:\n\n${escapeHtml(String(replyText).slice(0, 2500))}`, parse_mode: "HTML" });
  await telegram(env, "sendMessage", { chat_id: adminChatId, text: result?.ok ? "✅ تم إرسال الرد." : "❌ تعذّر الإرسال — ربما حظر المستخدم البوت." });
}
async function handleAdminReply(env, message, text) {
  const parts = text.split(/\s+/u);
  const target = parts[1] ?? "";
  const reply = text.slice("/reply".length + target.length + 1).trim();
  if (!/^\d+$/u.test(target) || !reply) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /reply <user_id> <نص الرد>\nأو اضغط زر «↩️ رد سريع» على رسالة المستخدم مباشرة." }); return; }
  await sendReplyToUser(env, message.chat.id, target, reply);
}

// ---- Template broadcast confirmation (tpl| callbacks) ----
async function handleTemplateCallback(env, callback) {
  const answer = (extra = {}) => telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, ...extra });
  const chatId = callback.message?.chat?.id;
  if (!isAdmin(env, callback.from?.id) || !chatId) return answer();
  const [, action, name = ""] = String(callback.data ?? "").split("|");
  const templates = await broadcastTemplates(env);
  const tpl = templates[name];
  if (action === "no" || !tpl?.messageId) {
    await answer();
    await telegram(env, "editMessageText", { chat_id: chatId, message_id: callback.message.message_id, text: "تم الإلغاء." });
    return;
  }
  const started = await storeCall(env, { op: "bcstart", exclude: [...adminIds(env), ...(await optOutList(env))], fromChat: tpl.chatId, messageId: tpl.messageId });
  await answer();
  await telegram(env, "editMessageText", {
    chat_id: chatId,
    message_id: callback.message.message_id,
    text: started.busy ? "⏳ يوجد إرسال جماعي جارٍ بالفعل." : !started.started ? "لا يوجد مستخدمون لإرسال الرسالة إليهم." : `🚀 بدأ الإرسال إلى ${Number(started.total).toLocaleString("en-US")} مستخدم. سأرسل تقريرًا عند الانتهاء.`,
  });
}
const FIRST_TIME_TEXT =
  "مرحبًا بك! يبدو أنك تستخدم البوت لأول مرة، الرجاء إدخال اسمك بدون رموز للبدء في استخدام القاموس القبطي الناطق.";
const NAME_RETRY_TEXT = "الرجاء إدخال اسمك صحيحاً بالحروف فقط بدون رموز ولا أرقام.";
const HELP_TEXT = `${BOT_TITLE}\n\nأهلًا بك في القاموس.\n\nاكتب الكلمة مباشرة، مثل:\nⲁⲛⲁⲩ\nwater\nماء\n\nسأبحث في القبطية والعربية والإنجليزية والفرنسية والألمانية والنطق.\n\nاكتب الكلمة أو أول حروفها لتظهر لك اقتراحات بالكلمات التي تبدأ بها.`;

// /share — إعلان إطلاق النسخة الثانية (نص طويل + صورة البوستر).
// النص حرفيًا كما كتبه المستخدم؛ الصورة مرفوعة على R2.
const SHARE_POSTER_URL = "https://pub-e39b5be260724e0ea1bbf6a7db089987.r2.dev/poster-v10.jpg";

// Welcome how-to voice note for brand-new users (10 Dec 2026): Egyptian
// Arabic, ElevenLabs Sattar voice, 41.5s. Hosted on R2 under the stable key
// `welcome-voice.ogg` in bucket `coptic-lessons` — v4 take 2 (172,721 bytes;
// the dictionary name is pronounced «كيمي» / Kimi, not «خيمي» / Khimi).
// A later take re-uploads to the same key with no code change. Local copy:
// ~/workspace/welcome-voice/welcome-v4-take2.ogg (v3 takes are stale).
export const WELCOME_VOICE_URL = "https://pub-e39b5be260724e0ea1bbf6a7db089987.r2.dev/welcome-voice.ogg";

// Approved how-to video for brand-new users (11 Dec 2026): v2, 720x1280,
// 100.64s. Hosted on R2 under the stable key `howto-video.mp4` in bucket
// `coptic-lessons` — same public R2 host as the welcome voice. A later
// take re-uploads to the same key with no code change. Sent right after
// the welcome voice and right before the name prompt, once only.
export const HOWTO_VIDEO_URL = "https://pub-e39b5be260724e0ea1bbf6a7db089987.r2.dev/howto-video.mp4";
const SHARE_TEXT = `إطلاق النسخة الثانية من تطبيق القاموس القبطي الناطق Ⲭⲏⲙⲓ | Coptic Dictionary 😍🎉

بعد إطلاق النسخة الأولى التجريبية، يُسعدنا أن نقدم لكم النسخة الثانية من القاموس القبطي الناطق Ⲭⲏⲙⲓ، بإصدار أكثر تطورًا وشمولًا، يضم حوالي 17,000 كلمة متنوعة، إلى جانب مجموعة كبيرة من المميزات والإضافات الجديدة التي تهدف إلى تسهيل تعلم اللغة القبطية والبحث في مفرداتها.

📚 أبرز إمكانيات ومميزات القاموس:

🔹 قاعدة بيانات لغوية موسّعة: تضم حوالي 17,000 كلمة قبطية متنوعة، لتوفير مرجع لغوي واسع للبحث والتعلم.

🔹 النطق الصوتي للكلمات: إمكانية الاستماع إلى النطق الصوتي للمفردات القبطية، مما يساعد على التعرف على نطق الكلمات وتعلمها بصورة عملية.

🔹 واجهة بحث سهلة وسريعة: إمكانية البحث عن الكلمات والوصول إلى معانيها من خلال واجهة استخدام بسيطة وميسرة.

🔹 دعم منصات وأنظمة تشغيل متعددة: أصبح بإمكانكم استخدام القاموس من خلال مجموعة متنوعة من الأجهزة والأنظمة، سواء الهواتف أو أجهزة الكمبيوتر، بالإضافة إلى الموقع الإلكتروني وبوتات المحادثة.

📱 ميزة خاصة بتطبيق الأندرويد:

من أبرز المميزات التي ينفرد بها تطبيق الأندرويد إمكانية تحميل الملفات الصوتية والاحتفاظ بها على جهازك، لتتمكن من الاستماع إلى نطق الكلمات القبطية في أي وقت، حتى دون الحاجة إلى الاتصال بالإنترنت، وذلك بعد تحميلها لأول مرة.

وهذه الميزة متاحة داخل تطبيق الأندرويد، لتمنح مستخدميه تجربة مختلفة عن استخدام القاموس من خلال البوتات.

🎧 والأفضل من ذلك أن الحجم الإجمالي للملفات الصوتية لا يتجاوز 40 ميجابايت فقط!

⚠️ تنويه مهم: القاموس مرجع لغوي متخصص في عرض معاني الكلمات المفردة، وليس أداة لترجمة الجمل والنصوص الكاملة.

📖 إضافة قسم جديد: الكتاب المقدس 😍

إضافة قسم مميز للكتاب المقدس، يتيح الاطلاع على نصوصه وترجماته باللغات المختلفة، وفي مقدمتها اللغة القبطية، إلى جانب لغات أخرى مثل السريانية واليونانية والعبرية والإنجليزية. 😍

🔔 نظام الإشعارات اليومية 😍

إضافة مجموعة متنوعة من الإشعارات اليومية وإشعارات المناسبات، ومن أبرزها إشعار الكلمة القبطية اليومية، بهدف تعزيز التعلم المستمر والتفاعل مع اللغة والتراث القبطي.

ولكي تعمل هذه الميزة لديكم، يُرجى تفعيل الإشعارات الخاصة بالتطبيق.

✨ تحسينات وإضافات جديدة

العديد من التحسينات والتطويرات والمميزات الإضافية التي ندعوكم لاكتشافها بأنفسكم!

━━━━━━━━━━━━━━━━━━

📱 طرق استخدام القاموس القبطي الناطق Ⲭⲏⲙⲓ:

أصبح القاموس متاحًا الآن على مجموعة متنوعة من الأنظمة والأجهزة، بالإضافة إلى بوتات المحادثة، لتسهيل الوصول إليه واستخدامه من أي مكان! 😍

1️⃣ تطبيق الأندرويد (Android):
https://is.gd/copticdictionary

2️⃣ تطبيق الآيفون (iOS):
https://copticdictionry.neocities.org/iphone

🎬 فيديو شرح تثبيت تطبيق الآيفون:
https://is.gd/khmi_iphone_vid

3️⃣ تطبيق الويندوز (Windows):
https://is.gd/khmi_windows

4️⃣ تطبيق الماك بمعالجات Apple Silicon (M1 وما بعدها):
https://is.gd/khmi_mac_m1

5️⃣ تطبيق الماك بمعالجات Intel:
https://is.gd/khmi_mac_intel

6️⃣ تطبيق لينكس (Linux):
https://is.gd/khmi_linux

7️⃣ الموقع الإلكتروني:
https://copticdictionry.neocities.org/

8️⃣ بوت تيليجرام للقاموس:
https://t.me/Coptic_Dictionary_bot

📚 وأيضًا بوت تعلم اللغات القديمة:

يمكنكم الاستفادة من بوت مخصص لتعلم اللغة القبطية والهيروغليفية واليونانية:
https://t.me/Coptic2_bot

━━━━━━━━━━━━━━━━━━

❤️ ساهموا في نشر المعرفة!

ندعوكم لمشاركة هذا العمل مع جميع أحبائكم وأصدقائكم والمهتمين باللغة القبطية والتراث المصري القديم، للمساهمة في نشر المعرفة وإيصال هذا المشروع إلى أكبر عدد ممكن من المهتمين، حتى تعم الفائدة. 😍❤️

وإذا تعذر عليك تحميل نسخة القاموس للاندرويد أو لديك أي استفسار، يمكنك التواصل مع مبرمج القاموس من خلا الفيسبوك: https://www.facebook.com/ebram55 أو من خلال الواتساب:  https://wa.me/@Ebram_El_masry أو من خلال التيليجرام: https://telegram.me/Abraam55 وسيتم ارسال لك نسخة ملف الـ APK جاهزة للتثبيت المباشر😍 

━━━━━━━━━━━━━━━━━━

Ebram Merzik

ⲬⲎⲘⲒ | COPTIC DICTIONARY
`;

// /share — السطر الختامي بعد الصورة: دعوة النشر والمشاركة.
const SHARE_CLOSING_TEXT = "نرجو منك نشر ومشاركة البوست السابق في صفحتك وجروباتك ولكل احبائك ليستفيد الجميع من هذا العمل الضخم ❤️❤️😍";

// /share sends the announcement (SHARE_TEXT) + poster + share line.
// The FAQ download entry sends the LINKS LIST instead (sendLinksList):
// «عايز انزل البرنامج» wants the links, not the announcement.
async function sendLinksContent(env, chatId) {
  await telegram(env, "sendMessage", { chat_id: chatId, text: SHARE_TEXT, parse_mode: "HTML", disable_web_page_preview: true });
  const photoRes = await telegram(env, "sendPhoto", { chat_id: chatId, photo: SHARE_POSTER_URL });
  if (!photoRes?.ok) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: `⚠️ عذراً، لم أتمكن من إرسال صورة الإعلان.\nالسبب من تليجرام: ${photoRes?.description ?? "unknown"}` });
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text: SHARE_CLOSING_TEXT, disable_web_page_preview: true });
}

// /links — قائمة الروابط فقط: 10 روابط، بلا بوت واتساب ولا بوت ماسنجر
// (حذفهما المستخدم 16 ديسمبر 2026)، وبلا نص إعلان ولا صورة.
const LINKS_TEXT = `🔗 روابط القاموس القبطي Ⲭⲏⲙⲓ
📲 التطبيق (أندرويد): https://is.gd/copticdictionary
🌐 الموقع الإلكتروني: https://copticdictionry.neocities.org/
📱 تيليجرام: https://t.me/Coptic_Dictionary_bot
🍏 تطبيق الآيفون (iOS): https://copticdictionry.neocities.org/iphone
🎬 فيديو شرح تثبيت تطبيق الآيفون: https://is.gd/khmi_iphone_vid
🪟 تطبيق الويندوز (Windows): https://is.gd/khmi_windows
💻 تطبيق الماك بمعالجات Apple Silicon (M1 وما بعدها): https://is.gd/khmi_mac_m1
🖥️ تطبيق الماك بمعالجات Intel: https://is.gd/khmi_mac_intel
🐧 تطبيق لينكس (Linux): https://is.gd/khmi_linux
📚 بوت تعلم اللغات القديمة: https://t.me/Coptic2_bot
`;

// /links sends ONLY the links list — one message, no announcement text,
// no poster, no closing line (user correction 4 Dec ~07:23).
async function sendLinksList(env, chatId) {
  await telegram(env, "sendMessage", { chat_id: chatId, text: LINKS_TEXT, disable_web_page_preview: true });
}

// /donate — رابط لوحة التبرع في الموقع (10 ديسمبر 2026، مختصر بأمر
// المستخدم في اليوم نفسه): DONATE_TEXT (src/faq.js) — سطران فقط،
// بلا أي تفاصيل دفع في نص البوت؛ التفاصيل كلها في لوحة التبرع على
// الموقع. رسالة نصية واحدة، بلا صورة ولا أزرار. The FAQ donate
// intent and the /donate command share this one canonical copy.
async function sendDonate(env, chatId, user, message) {
  await telegram(env, "sendMessage", { chat_id: chatId, text: DONATE_TEXT, disable_web_page_preview: true });
  // Usage tracking (2026-12-10): logged AFTER the reply is sent, so a
  // logging failure can never break or delay it — recordDonateHit fails
  // silent by design.
  const { code, name } = donateIdentity(user, message);
  await recordDonateHit(env, { platform: "telegram", event: "donate_command", code, name });
}

// ---- KHMI_NOFICATION watch (طلب المستخدم 27 نوفمبر 2026) ----
// عند تسجيل جهاز جديد في تبويب KHMI_NOFICATION بورقة "coptic"، يبعت
// البوت رسالة للأدمن. الفحص يشتغل من الـ cron كل 5 دقائق (scheduled)
// ويقرأ الورقة بنفس طريقة /importsheet: CSV عام عبر gviz بدون مصادقة.
// القاعدة: أي صف جديد (معرّف جهاز لم يُرَ من قبل) = تسجيل جديد، حتى
// لو كان نفس الهاتف سجّل تاني — لأن معرّف الجهاز نفسه يتغير مع كل
// تسجيل (لاحقة عشوائية بعد release-keys_). الصفوف تُحذف أحيانًا من
// الورقة (تنضيف المكرر)، فالمقارنة بمجموعة المعرّفات لا بالعدد فقط.
// المعرّفات تُحفظ مجزأة (300 في كل مفتاح) لأن قيمة واحدة في تخزين
// الـ DO محدودة (~128KB) والورقة بتكبر مع الوقت.
const KHMI_SHEET_ID = "1kZKjF2KDsGT0HslGSenN-pDTzx4FpX0QDPqX0ZOnriY";
const KHMI_SHEET_TAB = "KHMI_NOFICATION";
// Only columns A (device_id) and G (language) are fetched: the full sheet
// is ~490KB per read, the two columns ~66KB — the 5-minute cron tick on
// the Workers Free plan has just 10 ms of CPU per invocation, so the
// smaller payload keeps the parse far inside that budget.
const KHMI_CSV_URL = `https://docs.google.com/spreadsheets/d/${KHMI_SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(KHMI_SHEET_TAB)}&tq=select%20A%2CG`;
const KHMI_NOTIFY_META_KEY = "khmi:notify";
const KHMI_NOTIFY_CHUNK_SIZE = 300;
const KHMI_NOTIFY_MAX_DEVICES = 10;
const khmiNotifyChunkKey = (i) => `khmi:notify:ids:${i}`;

// موديل سامسونج -> الاسم التسويقي (مبني من الموديلات الفعلية في الورقة).
// أي موديل مش في الجدول بيرجع "Samsung <الموديل>" بدل ما نخمن اسمًا.
const KHMI_SAMSUNG_MODELS = {
  A022F: "Galaxy A02", A032F: "Galaxy A03 Core", A037F: "Galaxy A03s",
  A045F: "Galaxy A04", A047F: "Galaxy A04s", A047M: "Galaxy A04s",
  A057F: "Galaxy A05s", A057G: "Galaxy A05s", A065F: "Galaxy A06",
  A075F: "Galaxy A07", A105F: "Galaxy A10", A107F: "Galaxy A10s",
  A125F: "Galaxy A12", A127F: "Galaxy A12", A135F: "Galaxy A13",
  A137F: "Galaxy A13", A145F: "Galaxy A14", A145P: "Galaxy A14",
  A155F: "Galaxy A15", A165F: "Galaxy A16", A175F: "Galaxy A17",
  A217F: "Galaxy A21s", A225F: "Galaxy A22", A226B: "Galaxy A22",
  A235F: "Galaxy A23", A245F: "Galaxy A24", A256E: "Galaxy A25",
  A266B: "Galaxy A26", A305F: "Galaxy A30", A307F: "Galaxy A30s",
  A315F: "Galaxy A31", A325F: "Galaxy A32", A326B: "Galaxy A32",
  A336E: "Galaxy A33", A346E: "Galaxy A34", A356E: "Galaxy A35",
  A366B: "Galaxy A36", A525F: "Galaxy A52", A528B: "Galaxy A52s",
  A546E: "Galaxy A54", A556E: "Galaxy A55", A566B: "Galaxy A56",
  A576B: "Galaxy A57", A605F: "Galaxy A6+", A715F: "Galaxy A71",
  A725F: "Galaxy A72", A736B: "Galaxy A73", A920F: "Galaxy A9",
  F731B: "Galaxy Z Flip5", F916B: "Galaxy Z Fold2",
  G780F: "Galaxy S20 FE", G973F: "Galaxy S10", G975F: "Galaxy S10+",
  G981N: "Galaxy S20", G990B: "Galaxy S21 FE", G990E: "Galaxy S21 FE",
  G990U: "Galaxy S21 FE", G991U: "Galaxy S21", G998B: "Galaxy S21 Ultra",
  J410F: "Galaxy J4+", M127F: "Galaxy M12", M315F: "Galaxy M31",
  M515F: "Galaxy M51", M526B: "Galaxy M52", N770F: "Galaxy Note10 Lite",
  N975F: "Galaxy Note10+", N985F: "Galaxy Note20 Ultra",
  P610X: "Galaxy Tab S6 Lite", P613X: "Galaxy Tab S9 FE", P615X: "Galaxy Tab S6 Lite",
  S711U: "Galaxy S23 FE", S731B: "Galaxy S25 FE", S901B: "Galaxy S22",
  S908E: "Galaxy S22 Ultra", S916B: "Galaxy S23+", S916U: "Galaxy S23+",
  S926W: "Galaxy S24+", S928B: "Galaxy S24 Ultra", S928W: "Galaxy S24 Ultra",
  S936B: "Galaxy S25", S938B: "Galaxy S25 Ultra", S948B: "Galaxy S26 Ultra",
  T225N: "Galaxy Tab A7 Lite", T505N: "Galaxy Tab A7", T870X: "Galaxy Tab S7",
  X115X: "Galaxy Tab A9", X216B: "Galaxy Tab A9+",
};
const KHMI_BRANDS = {
  samsung: "Samsung", honor: "HONOR", huawei: "HUAWEI", oppo: "OPPO",
  realme: "realme", redmi: "Redmi", infinix: "Infinix", poco: "POCO",
  itel: "Itel", nokia: "Nokia", xiaomi: "Xiaomi", alcatel: "Alcatel",
  iku: "iKU", motorola: "Motorola",
};

// محلل CSV صغير (حقول مقتبسة، "" داخل الاقتباس، فواصل، وأسطر مضمّنة).
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const src = String(text ?? "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// اسم مقروء لمعرّف جهاز من KHMI_NOFICATION. بصمة سامسونج شكلها
// "samsung/a16nsxx/a16:16/BP2A.../A165FXXU5CYK1:user/release-keys_xxx"
// والموديل في الجزء الخامس؛ باقي الماركات كودها في الجزء الثاني.
export function describeKhmiDevice(deviceId) {
  const id = String(deviceId ?? "").trim();
  if (!id) return "جهاز غير معروف";
  if (id.startsWith("Android_")) return "جهاز Android";
  if (id.startsWith("iOS_")) return "جهاز iPhone";
  if (id.startsWith("Linux_")) return "جهاز كمبيوتر";
  if (id.startsWith("Windows_")) return "جهاز كمبيوتر";
  if (id.startsWith("unknown_")) return "جهاز غير معروف";
  const parts = id.split("/");
  if (parts.length < 2) return id.slice(0, 40);
  const brandKey = parts[0].toLowerCase();
  const brand = KHMI_BRANDS[brandKey] ?? (parts[0].charAt(0).toUpperCase() + parts[0].slice(1));
  const code = parts[1] ?? "";
  if (brandKey === "samsung") {
    const modelSeg = String(parts[4] ?? "").split(":")[0];
    const model = /^([A-Z]+\d+[A-Z]?)/u.exec(modelSeg)?.[1] ?? "";
    if (model && KHMI_SAMSUNG_MODELS[model]) return `Samsung ${KHMI_SAMSUNG_MODELS[model]}`;
    if (model) return `Samsung ${model}`;
    return `Samsung ${code}`;
  }
  const clean = code.replace(/(_global|_eea|_in|_gen|-OP-F1|-OP)$/u, "");
  return clean ? `${brand} ${clean}` : brand;
}

// صفوف الورقة من نص الـ CSV: {id, lang} لكل صف معرّفه غير فاضي
// (العمود A = device_id، G = اللغة). الصف الأول هيدر.
export function khmiRowsFromCsv(csvText) {
  const rows = parseCsv(csvText);
  const out = [];
  for (const row of rows.slice(1)) {
    const id = String(row?.[0] ?? "").trim();
    if (!id) continue;
    out.push({ id, lang: String(row?.[1] ?? "").trim() });
  }
  return out;
}

async function khmiLoadState(env) {
  const meta = (await storeCall(env, { op: "get", key: KHMI_NOTIFY_META_KEY })).value ?? null;
  if (!meta) return null;
  const chunks = Number(meta.chunks) || 0;
  if (!chunks) return { ...meta, ids: [] };
  const parts = await Promise.all(
    Array.from({ length: chunks }, (_, i) => storeCall(env, { op: "get", key: khmiNotifyChunkKey(i) }).then((r) => r.value ?? []).catch(() => [])),
  );
  return { ...meta, ids: parts.flat() };
}

async function khmiSaveState(env, state) {
  const ids = state.ids ?? [];
  const chunks = Math.max(1, Math.ceil(ids.length / KHMI_NOTIFY_CHUNK_SIZE));
  for (let i = 0; i < chunks; i++) {
    await storeCall(env, { op: "put", key: khmiNotifyChunkKey(i), value: ids.slice(i * KHMI_NOTIFY_CHUNK_SIZE, (i + 1) * KHMI_NOTIFY_CHUNK_SIZE) });
  }
  await storeCall(env, { op: "put", key: KHMI_NOTIFY_META_KEY, value: { chunks, count: ids.length, checkedAt: state.checkedAt, notifiedAt: state.notifiedAt ?? null } });
}

// فحص دوري واحد: يقرأ الورقة، يقارن معرّفاتها بالمحفوظ، ويبعت للأدمن
// عند أي تسجيل جديد. أول تشغيل بيحفظ الأساس بس من غير رسالة (عشان ما
// يبعتش 1150 جهاز مرة واحدة). قراءة فاضية أو ناقصة أكتر من النص بتتعتبر
// فشل قراءة: لا تحديث للأساس ولا رسالة. لا ترمي استثناء أبدًا — المتصل
// (scheduled) لازم يكمل شغله حتى لو الفحص فشل.
export async function checkKhmiNotifications(env) {
  if (!env.USERS) return { ok: false, reason: "no-store" };
  let csvText;
  try {
    const resp = await fetch(KHMI_CSV_URL, { signal: AbortSignal.timeout(30000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    csvText = await resp.text();
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "fetch-failed" };
  }
  const rows = khmiRowsFromCsv(csvText);
  if (!rows.length) return { ok: false, reason: "empty-sheet" };
  let prev = null;
  try { prev = await khmiLoadState(env); } catch { prev = null; }
  const prevIds = new Set(prev?.ids ?? []);
  const prevCount = Number(prev?.count) || 0;
  if (prev && rows.length < prevCount * 0.5) return { ok: false, reason: "suspicious-drop" };
  const fresh = [];
  const seenFresh = new Set();
  for (const r of rows) {
    if (!prevIds.has(r.id) && !seenFresh.has(r.id)) { seenFresh.add(r.id); fresh.push(r); }
  }
  const state = { ids: rows.map((r) => r.id), count: rows.length, checkedAt: Date.now(), notifiedAt: prev?.notifiedAt ?? null };
  try { await khmiSaveState(env, state); } catch { return { ok: false, reason: "save-failed" }; }
  if (!prev || !fresh.length) return { ok: true, count: rows.length, newDevices: [], firstRun: !prev };
  const shown = fresh.slice(0, KHMI_NOTIFY_MAX_DEVICES);
  const langSuffix = (lang) => (lang === "ar" ? " (عربي)" : lang ? ` (${lang})` : "");
  const names = shown.map((r) => describeKhmiDevice(r.id) + langSuffix(r.lang)).join("، ");
  const extra = fresh.length > shown.length ? ` (+${fresh.length - shown.length} أخرى)` : "";
  const head = fresh.length === 1 ? "📱 جهاز جديد سجّل في الإشعارات!" : `📱 ${fresh.length} أجهزة جديدة سجّلت في الإشعارات!`;
  const countLine = rows.length > prevCount
    ? `العدد زاد من ${prevCount} لـ ${rows.length} (+${rows.length - prevCount}).`
    : `العدد الحالي: ${rows.length}.`;
  const deviceLine = fresh.length === 1 ? `الجهاز الجديد: ${names}${extra}.` : `الأجهزة الجديدة: ${names}${extra}.`;
  await telegram(env, "sendMessage", { chat_id: DEFAULT_ADMIN_IDS, text: `${head}\n${countLine}\n${deviceLine}`, disable_web_page_preview: true });
  try { await khmiSaveState(env, { ...state, notifiedAt: Date.now() }); } catch { /* التنبيه وصل؛ حفظ وقت الإرسال ثانوي */ }
  return { ok: true, count: rows.length, newDevices: shown.map((r) => ({ id: r.id, name: describeKhmiDevice(r.id), lang: r.lang })) };
}

async function handleKhmiStatus(env, chatId) {
  let state = null;
  try { state = env.USERS ? await khmiLoadState(env) : null; } catch { state = null; }
  if (!state) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "📱 مراقبة تسجيلات الإشعارات (KHMI_NOFICATION)\nلم يبدأ الفحص بعد — أول فحص دوري يشتغل كل 5 دقائق، وهيبعت لك رسالة هنا عند أي تسجيل جديد." });
    return;
  }
  const checked = state.checkedAt ? formatCairoDateTime(state.checkedAt) : "—";
  const notified = state.notifiedAt ? formatCairoDateTime(state.notifiedAt) : "لم يُرسَل أي تنبيه بعد";
  await telegram(env, "sendMessage", { chat_id: chatId, text: `📱 مراقبة تسجيلات الإشعارات (KHMI_NOFICATION)\nالعدد الحالي: ${state.count} جهاز\nآخر فحص: ${checked}\nآخر تنبيه: ${notified}\nالفحص شغال كل 5 دقائق، ويبعت لك رسالة هنا عند أي تسجيل جديد.` });
}


const ACCENT_MAP = { ὲ: "ⲉ", έ: "ⲉ", ὶ: "ⲓ", ί: "ⲓ", ὸ: "ⲟ", ό: "ⲟ", ὼ: "ⲱ", ώ: "ⲱ", ὴ: "ⲏ", ή: "ⲏ", ὰ: "ⲁ", ά: "ⲁ", ὺ: "ⲩ", ύ: "ⲩ" };
const ALEF_MAP = { أ: "ا", إ: "ا", آ: "ا", ٱ: "ا", ى: "ي", ة: "ه" };

const PLAIN_ASCII = /^[\x20-\x5f\x61-\x7e]*$/u;
const MARK_CHARS = /[\u0300-\u036f\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06edـ]/u;
const MARK_CHARS_ALL = /[\u0300-\u036f\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06edـ]/gu;
const FOLD_CHARS = /[أإآٱىةὲέὶίὸόὼώὴήὰάὺύ`]/u;
const FOLD_CHARS_ALL = /[أإآٱىةὲέὶίὸόὼώὴήὰάὺύ`]/gu;
const FOLD_MAP = { ...ALEF_MAP, ...ACCENT_MAP, "`": "" };
// Search punctuation: a word typed with a mark attached ("سلام؟", "peace!",
// "ⲁⲅⲁⲡⲏ؟") must find the bare word. Punctuation is stripped from the
// query AND from record fields (both sides go through normalize), so an
// exact/prefix lookup still matches. Letters and digits are never stripped.
// Parentheses are KEPT: sheet headwords carry gender/variant markers in
// parens ("ⲁⲅⲁⲡⲏ (ⲧ)", 6,827 records) and bareHeadword() strips the
// parenthesised group AFTER normalize — stripping "(" / ")" here would
// turn the key into "ⲁⲅⲁⲡⲏ ⲧ" and break bare-word exact matches.
const PUNCT_CHARS = /\p{P}/u;
const PUNCT_CHARS_ALL = /\p{P}/gu;
const stripSearchPunct = (text) => text.replace(PUNCT_CHARS_ALL, (char) => (char === "(" || char === ")") ? char : "");

// Hot path (the search index normalizes ~130k words): plain Latin text skips every regex, other text only
// runs the replacements it actually needs.
// normalize() is pure, so its result is memoized per update: the search
// path normalizes the same query (and the same record fields) many
// times, and the memo turns the repeats into Map lookups. Cleared at
// the start of every update (handleUpdate) so it never grows across
// requests; a size cap covers long non-update requests.
const normalizeMemo = new Map();
function normalize(value) {
  const text = String(value ?? "");
  const hit = normalizeMemo.get(text);
  if (hit !== undefined) return hit;
  const out = normalizeUncached(text);
  if (normalizeMemo.size > 5000) normalizeMemo.clear();
  normalizeMemo.set(text, out);
  return out;
}
function normalizeUncached(value) {
  const text = String(value ?? "");
  if (PLAIN_ASCII.test(text)) {
    let out = text.toLowerCase();
    if (PUNCT_CHARS.test(out)) out = stripSearchPunct(out);
    return out.replace(/\s+/gu, " ").trim();
  }
  let out = text.normalize("NFKC").toLowerCase();
  if (PUNCT_CHARS.test(out)) out = stripSearchPunct(out);
  if (MARK_CHARS.test(out)) out = out.replace(MARK_CHARS_ALL, "");
  if (FOLD_CHARS.test(out)) out = out.replace(FOLD_CHARS_ALL, (char) => FOLD_MAP[char] ?? "");
  return out.replace(/\s+/gu, " ").trim();
}

// Build heavy structures only when first needed (cold starts and the user store never pay for them).
function lazy(build) {
  let value;
  let ready = false;
  return () => {
    if (!ready) {
      value = build();
      ready = true;
    }
    return value;
  };
}

// Recordings are linked to the word's permanent id (data/word_ids.json), never to its row position.
import { audioUrl, audioVersion, prebuiltAudioUrl, fetchPrebuiltSpeech, isSingleWordOgg, NEURAL_VOICE_VERSION } from "./neural-voice.js";
import { copticDateNow, alphabetText, letterStatsText, longestText, originsText, wordCountText, startsWithText, similarText, translateText, vocabText, startGuess, handleGuessReply } from "./features.js";
import { transliterateNameToCoptic, copticNameReply } from "./coptic-name.js";
import { matchFaq, normalizeFaqText, FAQ_CERT_LEVEL_TEXT, FAQ_LEARN_LEVEL_TEXT, DONATE_TEXT } from "./faq.js";
import { parseEmojiOnly, resolveEmojiWord, emojiFallbackReply } from "./emoji-reply.js";
import { formatTranslation, setReverseTarget } from "./translate.js";
import { translationInLanguage, pickQuizV2Question, dailyQuizType, suggestSimilar, helpText, retentionText, opsText, levenshtein } from "./new-features.js";
import { lookupCertificate, parseCertCsv } from "./certificates.js";
import { extractCodePattern } from "./exam-pattern.js";
import { getCodeFromMacro, buildGetCodeReply, buildGetCodeWhatsAppUrl, normalizeGetCodePhone, getCodePhoneValid, resolveGetCodeRegistryKey, getCodeRegistryKey, GET_CODE_SHEET_ID, GET_CODE_EXAMPLE_PHOTO_URL, GET_CODE_SCREENSHOT_REJECT_TEXT, verifyScreenshotOcr } from "./getcode.js";
import { MENUS_KEY, BUTTON_KINDS, MEDIA_KINDS, KIND_LABELS, ALLOWED_COMMANDS, VIDEO_MENU_ID, cleanMenuTitle, cleanMenuText, cleanButtonLabel, cleanUrl, cleanCommand, normalizeMenus, findMenu, findButton, rootMenus, descendantMenuIds, menuOpenText, menuAdminListText, menuAdminDetailText, parseMenuTarget, parseButtonTarget, addMenu, deleteMenu, addButton, deleteButton, moveButton, updateButton, ensureVideoMenu } from "./menu-builder.js";
import { createMenuStudio, resolveMenuLabel, buildReplyMenuKeyboard, buildRootReplyKeyboard, STUDIO_HOME_LABEL } from "./menu-studio.js";
import { getHiddenUi, setHiddenUi, toggleHiddenUi, stripHiddenCommands, stripHiddenReplyKeyboard, stripHiddenInlineKeyboard, isHiddenReplyText, isHiddenCommandText } from "./ui-visibility.js";
import { LEARN_LEVELS } from "./learn-manifest.js";
import { LEARN_IMPORT_KEY, LEARN_GET_CODE_TEXT, FINAL_EXAM_L1_TEXT, FINAL_EXAM_L2_TEXT, learnUploadItems, emptyImportState, normalizeImportState, importProgress, learnPendingItems, learnManifestHash, isImportStateTrusted, learnItemKey, findLearnLesson, learnLessonSendPlan, buildLearnMenus, mergeMenus, uploadLearnFile, runImportUploads, parseImportLearnArg, learnImportStartText, learnProgressText } from "./learn-import.js";
import { findOralLesson, lessonHasOral, oralLessonTitle, validateOralVoice, ORAL_LESSON_HAS_NO_ORAL_TEXT, ORAL_QUIZ_BUTTON, ORAL_QUIZ_LESSON_ID, ORAL_QUIZ_POLL_OPTIONS, quizTotalMarks, quizScore, newQuizState, buildQuizPollPayload, quizPollFeedbackText, quizRecordPromptText, quizRejectedText, quizFinalText, getOralQuizResult, saveOralQuizResult, ORAL_QUIZ_CANCEL_TEXT, ORAL_QUIZ_NO_LESSON_TEXT, loadQuizLesson, loadQuizData, saveQuizData, quizDataKey, quizHasData, fetchQuizAudio, quizAudioKey, materializeQuizRecord, listQuizResults, listQuizLessons, quizLessonForSync, quizAlreadyDoneText, quizLessonCompleted, formatQuizResults, quizResumeText, getSharedQuizState, saveSharedQuizProgress, saveSharedQuizDone } from "./oral-quiz.js";
import { ORAL_QUIZ_BUILD_MORE_BUTTON, ORAL_QUIZ_BUILD_DONE_BUTTON, ORAL_QUIZ_BUILD_CANCEL_TEXT, ORAL_QUIZ_BUILD_VOICE_STEPS, newBuildState, oralQuizLessonOptions, buildLessonPickerKeyboard, buildCorrectPickerKeyboard, buildMoreKeyboard, buildWordPromptText, buildVoicePromptText, buildCorrectPromptText, buildVoiceRejectedText, buildSavedText, buildDoneText, downloadTelegramVoice, saveQuizAudio, deleteQuizAudio, appendQuizWord, ORAL_QUIZ_EDIT_REPLACE_BUTTON, ORAL_QUIZ_EDIT_CHANGE_CORRECT_BUTTON, ORAL_QUIZ_EDIT_DELETE_BUTTON, ORAL_QUIZ_EDIT_DONE_BUTTON, ORAL_QUIZ_EDIT_CONFIRM_DELETE_BUTTON, ORAL_QUIZ_EDIT_KEEP_BUTTON, ORAL_QUIZ_EDIT_CANCEL_TEXT, newEditState, buildWordPickerKeyboard, buildEditActionKeyboard, editReplacePromptText, editReplacedText, editCorrectPromptText, editCorrectChangedText, editDeleteConfirmText, editDeletedText, editDoneText } from "./oral-quiz-builder.js";
import { buildShafawyGrade, postShafawyGrade } from "./shafawy-sheet.js";

// ---- reply-keyboard menus (real buttons under the field, no inline) --------
// The position of a user inside the menus is remembered so a plain-text tap can
// be resolved without any callback data.
const PLAIN_CALLBACK = "__plain__";
const menuNavFrom = (user) => (user?.menuNav ? String(user.menuNav) : null);
// Request budget: callers that already hold the user record pass it in, so the
// lookup is not repeated (and the nav write only happens when the position
// really changes — tapping buttons inside the same menu costs no write at all).
async function menuNavOf(env, userId, known) {
  if (known !== undefined) return menuNavFrom(known);
  const user = await getUser(env, userId);
  return menuNavFrom(user);
}
async function setMenuNav(env, userId, menuId, known) {
  if (!env.USERS) return;
  const target = menuId ? String(menuId) : null;
  if (known !== undefined && menuNavFrom(known) === target) return;
  // One round trip: the object rewrites its own record atomically, so two quick
  // taps can never overwrite each other's nav state.
  try {
    await storeCall(env, { op: "setnav", userId, value: target });
  } catch (error) {
    console.error("Menu nav save failed", error instanceof Error ? error.message : "unknown error");
  }
  patchRegisteredCache(userId, target ? { menuNav: target } : { menuNav: undefined });
}
async function openReplyMenu(env, chatId, userId, menu) {
  if (!chatId) return;
  const stored = await loadMenus(env);
  const target = typeof menu === "string" ? findMenu(stored, menu) : menu;
  if (!target) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "⚠️ هذه القائمة غير موجودة. أرسل /learnhere لعرض القوائم." });
    return;
  }
  await setMenuNav(env, userId, target.id);
  const admin = isAdmin(env, userId);
  const keyboard = buildReplyMenuKeyboard(stored, target, { isAdmin: admin });
  let text = menuOpenText(target);
  const visibleButtons = (target.buttons ?? []).some((button) => admin || !button.adminOnly);
  if (!visibleButtons) {
    text += target.id === VIDEO_MENU_ID
      ? `\n\n🎬 لا توجد دروس فيديو بعد.${admin ? "\nأضف أول درس من /menuadmin." : ""}`
      : `\n\n🔘 لا توجد أزرار في هذه القائمة بعد.${admin ? "\nأضف أول زر من /menuadmin." : ""}`;
  }
  await sendMenuMessage(env, chatId, text, keyboard);
}
async function followMenuHit(env, chatId, userId, hit, reactMessageId = undefined) {
  // Tapping any menu button leaves the certificate flow and the get-code
  // flow (the button's own action runs right after, so a cert/get-code
  // button re-sets its own flag itself).
  const hitUser = await getUser(env, userId);
  if (hitUser?.certAwaiting || hitUser?.faqCertLevel || hitUser?.faqLearnLevel || hitUser?.getcodeStep || hitUser?.getcodeScreenshotAwaiting || hitUser?.copticNameAwaiting || hitUser?.translateAwaiting || hitUser?.oralQuiz || hitUser?.oralQuizBuild || hitUser?.oralQuizEdit) await saveUser(env, userId, { ...hitUser, certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, copticNameAwaiting: undefined, translateAwaiting: undefined, oralQuiz: undefined, oralQuizBuild: undefined, oralQuizEdit: undefined });
  if (hit.kind === "admin") {
    await studio.handleCommand(env, chatId, userId);
    return true;
  }
  if (hit.kind === "menu") { await openReplyMenu(env, chatId, userId, hit.menu); return true; }
  if (hit.kind === "button") {
    await handleMenuButton(env, {
      id: PLAIN_CALLBACK,
      from: { id: userId },
      message: { chat: { id: chatId } },
      data: `mb|btn|${hit.menu.id}|${hit.button.id}`,
      // The user's tap message id (handleMenuButton reads
      // callback.reactMessageId). Lesson / video buttons no longer react
      // (dictionary-only, user 2026-11-28); the id rides along unused.
      reactMessageId,
    });
    return true;
  }
  return false;
}
const studio = createMenuStudio({
  telegram,
  escapeHtml,
  loadMenus,
  saveMenus,
  getUser,
  saveUser,
  logAdminAction,
  isAdmin,
});
import { repeatSingleWordOgg } from "./ogg-repeat.js";
const VOICE_PREFIX = "voiceid:";
// The voice hash is part of the key, so a word whose voice was rebuilt is fetched and remembered again.
const neuralKey = (id) => `ttsid:${NEURAL_VOICE_VERSION}:${id}:${audioVersion(id)}`;
const voiceKey = (id) => `${VOICE_PREFIX}${id}`;
const repeatedRecordingKey = (fileId) => `rep3:${fileId}`;
const recordIndexById = lazy(() => {
  const map = new Map();
  records.forEach((record, index) => {
    if (record.id != null && !map.has(record.id)) map.set(record.id, index);
  });
  return map;
});

const ARABIC_LETTER = /[\u0600-\u06ff]/u;
const COPTIC_LETTER = /[\u2c80-\u2cff\u03e2-\u03ef]/u;
const GREEK_LETTER = /[\u0370-\u03ff\u1f00-\u1fff]/u;
const LATIN_LETTER = /[a-z]/iu;

// Lowercase/strip marks, then keep only letters/digits separated by single spaces.
function toTokens(normalized) {
  return normalized.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/gu, " ").trim();
}

function tokens(value) {
  return toTokens(normalize(value));
}

// True when `needle` (already tokenized) appears in `text` as whole word(s), never inside a longer word.
function hasWholeWords(text, needle) {
  return needle !== "" && ` ${text} `.includes(` ${needle} `);
}

const SUGGESTION_PAGE_SIZE = 10;
const SUGGESTION_TITLE = "اختر من الاقتراحات التالية:";
const SHORT_QUERY_MAX = 2;
const MORE_BUTTON_TEXT = {
  ar: "اعرض المزيد من الكلمات",
  en: "Show more words",
  fr: "Afficher plus de mots",
  de: "Mehr Wörter anzeigen",
};
const UI_TEXT = {
  ar: { word: "الكلمة", meaning: "المعنى", kind: "النوع", origin: "الأصل", more: "هناك معنى آخر للكلمة التي بحثت بها", next: "اضغط هنا لعرضه", end: "انتهت المعاني المتاحة لهذه الكلمة", choose: "اختر من الاقتراحات التالية:", previous: "السابق", pageNext: "التالي", noResult: "لا توجد نتائج حالياً لهذه الكلمة.", didYouMean: "🤔 هل تقصد:" },
  en: { word: "Word", meaning: "Meaning", kind: "Part of speech", origin: "Origin", more: "There is another meaning for the word you searched", next: "Click here to view it", end: "No more meanings are available for this word", choose: "Choose from the following suggestions:", previous: "Previous", pageNext: "Next", noResult: "No results are currently available for this word.", didYouMean: "🤔 Did you mean:" },
  fr: { word: "Mot", meaning: "Sens", kind: "Nature", origin: "Origine", more: "Il existe un autre sens pour le mot recherché", next: "Cliquez ici pour l’afficher", end: "Il n’y a plus de sens disponible pour ce mot", choose: "Choisissez parmi les suggestions suivantes :", previous: "Précédent", pageNext: "Suivant", noResult: "Aucun résultat n’est actuellement disponible pour ce mot.", didYouMean: "🤔 Vouliez-vous dire :" },
  de: { word: "Wort", meaning: "Bedeutung", kind: "Wortart", origin: "Herkunft", more: "Es gibt eine weitere Bedeutung für das gesuchte Wort", next: "Hier klicken, um sie anzuzeigen", end: "Für dieses Wort sind keine weiteren Bedeutungen verfügbar", choose: "Wählen Sie aus den folgenden Vorschlägen:", previous: "Zurück", pageNext: "Weiter", noResult: "Derzeit sind keine Ergebnisse für dieses Wort verfügbar.", didYouMean: "🤔 Meinten Sie:" },
};


function uiLanguage(searchKey = "") {
  const kind = searchKey ? scriptKind(normalize(searchKey)) : "ar";
  if (kind === "el") return "en";
  return UI_TEXT[kind] ? kind : "ar";
}

function uiTextFor(searchKey = "") {
  return UI_TEXT[uiLanguage(searchKey)] ?? UI_TEXT.ar;
}

function localizedValue(value, language) {
  return translateFieldValue(value, language);
}

function splitMeaning(value) {
  return String(value ?? "").split(/\s*[،,]\s*/u).map((part) => part.trim()).filter(Boolean);
}

// Search data is generated in CI and split into small static assets so neither startup nor
// an individual request has to parse/build the full dictionary index.
const SEARCH_FIELDS = ["coptic", "pronunciation", "english", "translation_fr", "translation_de"];
const WORD_FIELDS = {
  cop: ["coptic"],
  el: [],
  en: ["english"],
  fr: ["translation_fr"],
  de: ["translation_de"],
  ar: ["meaning"],
  other: ["pronunciation"],
};
const SEARCH_INDEX_BUCKET_COUNT = 256;
const SEARCH_INDEX_ENCODER = new TextEncoder();
const SEARCH_INDEX_CACHE = new Map();
const SCRIPT_KIND_CACHE = new Map();
const EMPTY_INDEX_BUCKET = { textExact: {}, textFirst: {}, textTwoGram: {}, meaningExact: {}, meaningFirst: {}, meaningTwoGram: {} };
const MAX_CACHED_INDEX_ASSETS = 48;

function searchIndexBucket(key) {
  let hash = 0x811c9dc5;
  for (const byte of SEARCH_INDEX_ENCODER.encode(key)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash & (SEARCH_INDEX_BUCKET_COUNT - 1);
}

function cacheIndexAsset(cacheKey, promise) {
  SEARCH_INDEX_CACHE.delete(cacheKey);
  SEARCH_INDEX_CACHE.set(cacheKey, promise);
  while (SEARCH_INDEX_CACHE.size > MAX_CACHED_INDEX_ASSETS) {
    SEARCH_INDEX_CACHE.delete(SEARCH_INDEX_CACHE.keys().next().value);
  }
  promise.catch(() => {
    if (SEARCH_INDEX_CACHE.get(cacheKey) === promise) SEARCH_INDEX_CACHE.delete(cacheKey);
  });
  return promise;
}

async function loadIndexAsset(env, cacheKey, path, fallback, missingIsEmpty = false) {
  if (!env?.ASSETS) return fallback;
  const cached = SEARCH_INDEX_CACHE.get(cacheKey);
  if (cached) {
    SEARCH_INDEX_CACHE.delete(cacheKey);
    SEARCH_INDEX_CACHE.set(cacheKey, cached);
    return cached;
  }
  const pending = (async () => {
    const response = await env.ASSETS.fetch(`https://assets.local${path}`);
    if (response.status === 404 && missingIsEmpty) return fallback;
    if (!response.ok) throw new Error(`Search index asset failed (${response.status}): ${path}`);
    return response.json();
  })();
  return cacheIndexAsset(cacheKey, pending);
}

async function indexedRows(env, mapName, key) {
  const bucket = searchIndexBucket(key).toString(16).padStart(2, "0");
  const data = await loadIndexAsset(env, `terms:${bucket}`, `/search-index/terms/${bucket}.json`, EMPTY_INDEX_BUCKET);
  const map = data[mapName];
  return map && Object.hasOwn(map, key) ? map[key] : [];
}

async function findPrefixMatches(env, normalizedQuery) {
  const chars = Array.from(normalizedQuery);
  const key = chars.length === 1 ? chars[0] : chars.length === 2 ? chars.join("") : "";
  if (!key) return [];
  const assetKey = [...SEARCH_INDEX_ENCODER.encode(key)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return loadIndexAsset(env, `prefix:${assetKey}`, `/search-index/prefix/${assetKey}.json`, [], true);
}

async function wordEntries(env, kind, key) {
  const chars = Array.from(key);
  if (!chars.length) return [];
  const level = chars.length === 1 ? "one" : "two";
  const prefix = chars.slice(0, level === "one" ? 1 : 2).join("");
  const assetKey = [...SEARCH_INDEX_ENCODER.encode(prefix)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (level === "two") {
    return loadIndexAsset(env, `words:two:${kind}:${assetKey}`, `/search-index/words/two/${kind}/${assetKey}.json`, [], true);
  }
  const cacheKey = `words:one-built:${kind}:${assetKey}`;
  const cached = SEARCH_INDEX_CACHE.get(cacheKey);
  if (cached) {
    SEARCH_INDEX_CACHE.delete(cacheKey);
    SEARCH_INDEX_CACHE.set(cacheKey, cached);
    return cached;
  }
  const pending = (async () => {
    const rows = await loadIndexAsset(env, `words:rows-one:${kind}:${assetKey}`, `/search-index/words/rows-one/${kind}/${assetKey}.json`, [], true);
    const entries = new Map();
    for (const row of rows) {
      const record = records[row];
      const values = kind === "ar" ? splitMeaning(record?.meaning) : (WORD_FIELDS[kind] ?? []).flatMap((field) => splitMeaning(record?.[field]));
      for (const value of values) {
        const label = String(value ?? "").replaceAll("`", "").trim();
        const wordKey = normalize(label);
        if (!wordKey || !wordKey.startsWith(prefix)) continue;
        const entry = entries.get(wordKey);
        if (!entry) entries.set(wordKey, { key: wordKey, label, rows: [row] });
        else if (entry.rows[entry.rows.length - 1] !== row) entry.rows.push(row);
      }
    }
    return [...entries.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  })();
  return cacheIndexAsset(cacheKey, pending);
}

function cacheScriptKind(normalized, kind) {
  SCRIPT_KIND_CACHE.delete(normalized);
  SCRIPT_KIND_CACHE.set(normalized, kind);
  while (SCRIPT_KIND_CACHE.size > 512) SCRIPT_KIND_CACHE.delete(SCRIPT_KIND_CACHE.keys().next().value);
  return kind;
}

async function detectScriptKind(env, key) {
  const normalized = normalize(key);
  if (ARABIC_LETTER.test(normalized)) return "ar";
  if (COPTIC_LETTER.test(normalized)) return "cop";
  if (GREEK_LETTER.test(normalized)) return "el";
  if (!LATIN_LETTER.test(normalized)) return "other";
  const cached = SCRIPT_KIND_CACHE.get(normalized);
  if (cached) return cached;
  const kinds = ["fr", "de", "en"];
  const chars = Array.from(normalized);
  let found = "en";
  if (chars.length === 1) {
    const available = await Promise.all(kinds.map(async (kind) => {
      const initials = await loadIndexAsset(env, `word-initials:${kind}`, `/search-index/words/${kind}-initials.json`, [], true);
      return initials.includes(chars[0]);
    }));
    found = kinds.find((_, index) => available[index]) ?? "en";
  } else {
    const matches = await Promise.all(kinds.map(async (kind) => {
      const entries = await wordEntries(env, kind, normalized);
      return entries.some((entry) => entry.key === normalized || entry.key.startsWith(normalized));
    }));
    found = kinds.find((_, index) => matches[index]) ?? "en";
  }
  return cacheScriptKind(normalized, found);
}

// Index of the meaning part the query refers to (Arabic searches only); -1 means "show everything".
function matchedPartIndex(record, normalizedQuery) {
  if (!ARABIC_LETTER.test(normalizedQuery)) return -1;
  const needle = tokens(normalizedQuery);
  const parts = splitMeaning(record.meaning);
  const exact = parts.findIndex((part) => tokens(part) === needle);
  if (exact >= 0) return exact;
  return parts.findIndex((part) => normalize(part).startsWith(normalizedQuery) || hasWholeWords(tokens(part), needle));
}

function voiceRecordForSearch(record, searchKey) {
  if (scriptKind(normalize(searchKey)) !== "el" || record?.id == null) return record;
  const copticIndex = recordIndexById().get(record.id);
  return copticIndex == null ? record : records[copticIndex];
}

// Suggestions use the same language the user searched in; full meanings appear after tapping.
function suggestionLabel(record, normalizedQuery) {
  if (ARABIC_LETTER.test(normalizedQuery)) {
    const part = matchedPartIndex(record, normalizedQuery);
    const meanings = splitMeaning(record.meaning);
    return (meanings[part >= 0 ? part : 0] || meanings[0] || record.english || "—").trim().slice(0, 48);
  }
  if (COPTIC_LETTER.test(normalizedQuery)) return String(record.coptic ?? "").replaceAll("`", "").trim().slice(0, 48) || "—";
  const kind = scriptKind(normalizedQuery);
  if (kind === "el") return String(record.greek ?? "").replaceAll("`", "").trim().slice(0, 48) || "—";
  if (kind === "fr") return String(record.translation_fr ?? "").trim().slice(0, 48) || "—";
  if (kind === "de") return String(record.translation_de ?? "").trim().slice(0, 48) || "—";
  if (kind === "en") return String(record.english ?? "").trim().slice(0, 48) || "—";
  return String(record.greek ?? record.coptic ?? record.english ?? "—").replaceAll("`", "").trim().slice(0, 48);
}

function truncateBytes(value, maxBytes) {
  const encoder = new TextEncoder();
  let out = "";
  let used = 0;
  for (const char of String(value)) {
    const size = encoder.encode(char).length;
    if (used + size > maxBytes) break;
    out += char;
    used += size;
  }
  return out;
}

// Word-card buttons carry the USER's original search message id as a
// `~r<message_id>` suffix, so a tap can ❤️ that message: a Telegram
// callback query carries only the bot's message, never the user's. `~r`
// + digits is distinctive enough that no real button data ends with it
// (no dictionary key contains `~`, and user queries essentially never
// do). Buttons sent before this change have no suffix and keep working —
// they just don't react.
function reactIdSuffix(reactMessageId) {
  if (!reactMessageId) return "";
  return `~r${reactMessageId}`;
}
function withReactId(data, reactMessageId) {
  const suffix = reactIdSuffix(reactMessageId);
  if (!suffix) return data;
  const suffixed = `${data}${suffix}`;
  // Best-effort: when the button is already at the 64-byte cap, it goes
  // out without the suffix (works, just doesn't react) rather than
  // breaking the button.
  return new TextEncoder().encode(suffixed).length <= CALLBACK_DATA_MAX_BYTES ? suffixed : data;
}
function splitReactId(data) {
  const match = /^(.*)~r(\d+)$/su.exec(String(data ?? ""));
  if (!match) return { data: String(data ?? ""), reactMessageId: undefined };
  return { data: match[1], reactMessageId: Number(match[2]) };
}

function pageCallback(page, query, reactMessageId = undefined) {
  const prefix = `p|${page}|`;
  const suffix = reactIdSuffix(reactMessageId);
  return prefix + truncateBytes(query, CALLBACK_DATA_MAX_BYTES - prefix.length - suffix.length) + suffix;
}

function equalizeSuggestionLabels(labels) {
  // Telegram centers inline-button labels by default; do not add invisible padding that enlarges them.
  return labels.map((label) => String(label));
}
function renderSuggestions(query, normalizedQuery, matches, requestedPage, reactMessageId = undefined) {
  const ui = uiTextFor(query);
  const totalPages = Math.max(1, Math.ceil(matches.length / SUGGESTION_PAGE_SIZE));
  const page = Math.max(0, Math.min(requestedPage, totalPages - 1));
  const slice = matches.slice(page * SUGGESTION_PAGE_SIZE, (page + 1) * SUGGESTION_PAGE_SIZE);
  const languageQuery = uiLanguage(query) === "ar" ? "" : truncateBytes(query, CALLBACK_DATA_MAX_BYTES - 18 - reactIdSuffix(reactMessageId).length);
  const keyboard = slice.map((index) => {
    const part = matchedPartIndex(records[index], normalizedQuery);
    const base = part >= 0 ? `s|${index}|${part}${languageQuery ? `|${languageQuery}` : ""}` : `s|${index}${languageQuery ? `|${languageQuery}` : ""}`;
    return [{
      text: suggestionLabel(records[index], normalizedQuery),
      callback_data: withReactId(base, reactMessageId),
    }];
  });
  const navigation = [];
  if (page > 0) navigation.push({ text: ui.previous, callback_data: pageCallback(page - 1, query, reactMessageId) });
  if (page < totalPages - 1) navigation.push({ text: ui.pageNext, callback_data: pageCallback(page + 1, query, reactMessageId) });
  if (navigation.length) keyboard.push(navigation);
  return { text: ui.choose, reply_markup: { inline_keyboard: keyboard } };
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function formatRecord(record, partIndex = -1, searchedWord = "") {
  const parts = splitMeaning(record.meaning);
  const arabicPart = partIndex >= 0 && parts[partIndex] ? parts[partIndex] : parts.join("، ");
  // Show the user's searched word first. Any non-Coptic search (Arabic,
  // English, Greek, etc.) must show the Coptic headword as its counterpart;
  // only a Coptic search shows the Arabic meaning parts.
  const isCopticSearch = searchedWord === "" || scriptKind(normalize(searchedWord)) === "cop";
  const language = isCopticSearch ? "ar" : uiLanguage(searchedWord);
  const labels = UI_TEXT[language] ?? UI_TEXT.ar;
  // Headword shown to the user:
  //   - Coptic search -> the dictionary Coptic spelling (keeps jinkim/diacritics)
  //   - Arabic search -> the matching Arabic meaning FROM THE SHEET (keeps full tashkeel),
  //     not the user's bare typed query
  //   - other languages -> the user's typed query
  const displayedWord = isCopticSearch
    ? String(record.coptic ?? "").trim() || searchedWord
    : (language === "ar" ? arabicPart : searchedWord) || record.coptic;
  const fields = !isCopticSearch
    ? [
        [labels.word, displayedWord],
        [labels.meaning, record.coptic],
        [labels.kind, localizedValue(record.kind, language)],
        [labels.origin, localizedValue(record.origin, language)],
      ]
    : [
        [UI_TEXT.ar.word, displayedWord],
        [UI_TEXT.ar.meaning, arabicPart],
        [UI_TEXT.ar.kind, record.kind],
        [UI_TEXT.ar.origin, record.origin],
      ];
  const lines = [];
  for (const [label, raw] of fields) {
    const value = String(raw ?? "").trim();
    if (value) lines.push(`<b>${label}:</b> ${escapeHtml(value)}`);
  }
  return lines.join("\n");
}

const SAME_WORD_FIELDS = ["coptic", "english", "translation_fr", "translation_de"];

// Rows sharing a normalized Coptic or translation value, built once instead of scanning every row per lookup.
const sameWordRows = lazy(() => {
  const map = new Map();
  records.forEach((record, row) => {
    for (const field of SAME_WORD_FIELDS) {
      const value = normalize(record[field] ?? "");
      if (!value) continue;
      const list = map.get(value);
      if (!list) map.set(value, [row]);
      else if (list[list.length - 1] !== row) list.push(row);
    }
  });
  return map;
});

// Every row that is the same dictionary word as `index`, in sheet order.
function groupRows(index) {
  const base = records[index];
  const rows = new Set();
  for (const field of SAME_WORD_FIELDS) {
    const value = normalize(base?.[field] ?? "");
    if (value) for (const row of sameWordRows().get(value) ?? []) rows.add(row);
  }
  return [...rows].sort((a, b) => a - b);
}

// Keep meanings separate. The first option is the meaning that matched the query;
// following options are exposed one at a time through an inline button.
function meaningOptions(index, normalizedQuery = "", preferredPart = -1) {
  const base = records[index];
  if (!base) return [];
  const group = groupRows(index).map((row) => ({ record: records[row], row }));
  const options = [];
  const add = (row, part) => {
    const partText = splitMeaning(records[row]?.meaning)[part] ?? "";
    const key = normalize(partText) || `${row}:${part}`;
    if (!options.some((item) => item.key === key)) options.push({ key, index: row, part });
  };
  const firstPart = preferredPart >= 0 ? preferredPart : matchedPartIndex(base, normalizedQuery);
  if (firstPart >= 0) add(index, firstPart);
  else if (splitMeaning(base.meaning).length) add(index, 0);
  for (const { record, row } of group) {
    const parts = splitMeaning(record.meaning);
    for (let part = 0; part < parts.length; part += 1) add(row, part);
  }
  return options;
}

// The button walks one fixed list of meanings: each meaning is shown once, and the last one has no button.
// callback: n|<word row>|<first meaning part>|<step to show next>  (the list is rebuilt the same way every time).
function moreMeaning(options, baseIndex, nextStep = 1, callbackFor = undefined, keepSize = false, language = "ar", reactMessageId = undefined) {
  // Keep a blank terminal button so the last result has the same visual footprint.
  if (options.length <= nextStep) {
    return { reply_markup: { inline_keyboard: [[{ text: "\u2007", callback_data: "noop" }]] } };
  }
  const firstPart = Math.max(0, options[0].part);
  const data = callbackFor?.(nextStep) ?? `n|${baseIndex}|${firstPart}|${nextStep}`;
  return {
    reply_markup: { inline_keyboard: [[{ text: MORE_BUTTON_TEXT[language] ?? MORE_BUTTON_TEXT.ar, callback_data: withReactId(data, reactMessageId) }]] },
  };
}

// ---- Search like the original Apps Script bot ----
// 1) the typed word is an exact word -> show it (other meanings behind one button, each shown once);
// 2) otherwise -> the unique words that start with what was typed, as buttons; tapping one shows it.
function scriptKind(key) {
  if (ARABIC_LETTER.test(key)) return "ar";
  if (COPTIC_LETTER.test(key)) return "cop";
  if (GREEK_LETTER.test(key)) return "el";
  if (LATIN_LETTER.test(key)) {
    const normalized = normalize(key);
    return SCRIPT_KIND_CACHE.get(normalized) ?? "en";
  }
  return "other";
}

// Unique words starting with `key`, in sheet order.
async function prefixWords(env, kind, key, limit = 5000) {
  const sorted = await wordEntries(env, kind, key);
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (sorted[mid].key < key) low = mid + 1;
    else high = mid;
  }
  const found = [];
  for (let i = low; i < sorted.length && found.length < limit && sorted[i].key.startsWith(key); i += 1) found.push(sorted[i]);
  return found.sort((a, b) => a.rows[0] - b.rows[0]);
}

// Every meaning to show for an exact word, once each, in order.
// Sheet headwords often carry a gender marker, e.g. "ⲁⲃⲱⲕ (ⲡ)". A user typing the bare word
// must still land on that entry, so the exact lookup also accepts the headword without it.
function bareHeadword(value) {
  return normalize(value).replace(/\s*\([^)]*\)/gu, " ").replace(/\s+/gu, " ").trim();
}

async function exactChain(env, kind, key) {
  const entries = await wordEntries(env, kind, key);
  const entry = entries.find((item) => item.key === key) ?? entries.find((item) => item.key !== key && bareHeadword(item.key) === key);
  if (!entry) return [];
  const options = [];
  const seen = new Set();
  if (kind === "ar") {
    // Arabic search: one entry per row, showing ONLY the matched meaning part.
    // "More meanings" = the same Arabic word appearing in a DIFFERENT row (different Coptic word).
    // This prevents showing sibling comma-separated meanings (e.g. "قوة، شدة") as separate buttons.
    for (const row of entry.rows) {
      const matchedPart = matchedPartIndex(records[row], key);
      if (matchedPart < 0) continue;
      const partText = splitMeaning(records[row]?.meaning)[matchedPart] ?? "";
      const uniqueKey = `${normalize(records[row]?.coptic ?? row)}|${normalize(partText)}`;
      if (seen.has(uniqueKey)) continue;
      seen.add(uniqueKey);
      // The same Arabic translation may legitimately belong to several different
      // Coptic headwords. Keep each row as a separate option instead of merging
      // them by translation text, while duplicate rows for the same headword are
      // still collapsed.
      options.push({ key: uniqueKey, index: row, part: matchedPart });
    }
  } else if (kind === "cop") {
    for (const row of entry.rows) {
      for (const option of meaningOptions(row, "", -1)) {
        if (seen.has(option.key)) continue;
        seen.add(option.key);
        options.push(option);
      }
    }
  } else {
    for (const row of entry.rows) {
      const key = normalize(records[row]?.coptic ?? row);
      if (seen.has(key)) continue;
      seen.add(key);
      options.push({ key, index: row, part: -1 });
    }
  }
  return options;
}

function chainCallback(key) {
  return (step) => {
    const data = `x|${step}|${key}`;
    return new TextEncoder().encode(data).length <= CALLBACK_DATA_MAX_BYTES ? data : null;
  };
}

function renderWordSuggestions(query, words, requestedPage, reactMessageId = undefined) {
  const ui = uiTextFor(query);
  const totalPages = Math.max(1, Math.ceil(words.length / SUGGESTION_PAGE_SIZE));
  const page = Math.max(0, Math.min(requestedPage, totalPages - 1));
  const keyboard = words.slice(page * SUGGESTION_PAGE_SIZE, (page + 1) * SUGGESTION_PAGE_SIZE).map((word) => [{
    text: word.label.slice(0, 48),
    callback_data: withReactId(`w|${truncateBytes(word.key, CALLBACK_DATA_MAX_BYTES - 2 - reactIdSuffix(reactMessageId).length)}`, reactMessageId),
  }]);
  const navigation = [];
  if (page > 0) navigation.push({ text: ui.previous, callback_data: pageCallback(page - 1, query, reactMessageId) });
  if (page < totalPages - 1) navigation.push({ text: ui.pageNext, callback_data: pageCallback(page + 1, query, reactMessageId) });
  if (navigation.length) keyboard.push(navigation);
  return { text: ui.choose, reply_markup: { inline_keyboard: keyboard } };
}

function recordHasWholeWords(record, fields, needle) {
  if (!record) return false;
  for (const field of fields) {
    for (const value of splitMeaning(record[field])) {
      if (hasWholeWords(tokens(value), needle)) return true;
    }
  }
  return false;
}

async function findMatches(query, env) {
  const normalizedQuery = normalize(query);
  if (!normalizedQuery) return [];
  if (ARABIC_LETTER.test(normalizedQuery)) {
    // Arabic: match the sheet's meanings only, as whole words/phrases (never inside a longer word).
    const needle = tokens(normalizedQuery);
    if (!needle) return [];
    const words = needle.split(" ");
    const candidateKey = words.slice(0, 2).join(" ");
    const [exact, candidates, phraseRows] = await Promise.all([
      indexedRows(env, "meaningExact", needle),
      indexedRows(env, "meaningFirst", words[0]),
      words.length > 1 ? indexedRows(env, "meaningTwoGram", candidateKey) : Promise.resolve(null),
    ]);
    const exactRows = new Set(exact);
    const phraseSet = phraseRows ? new Set(phraseRows) : null;
    const matches = [];
    for (const row of candidates) {
      if (exactRows.has(row)) continue;
      if (phraseSet && !phraseSet.has(row)) continue;
      if (words.length <= 2 || recordHasWholeWords(records[row], ["meaning"], needle)) matches.push(row);
    }
    return exact.concat(matches);
  }
  const needle = toTokens(normalizedQuery);
  if (!needle) return [];
  const words = needle.split(" ");
  const candidateKey = words.slice(0, 2).join(" ");
  const [exact, candidates, phraseRows] = await Promise.all([
    indexedRows(env, "textExact", normalizedQuery),
    indexedRows(env, "textFirst", words[0]),
    words.length > 1 ? indexedRows(env, "textTwoGram", candidateKey) : Promise.resolve(null),
  ]);
  const exactRows = new Set(exact);
  const phraseSet = phraseRows ? new Set(phraseRows) : null;
  const partial = [];
  for (const row of candidates) {
    if (exactRows.has(row)) continue;
    if (phraseSet && !phraseSet.has(row)) continue;
    if (words.length <= 2 || recordHasWholeWords(records[row], SEARCH_FIELDS, needle)) partial.push(row);
  }
  return exact.concat(partial);
}

// The side ("/") menu: exactly these six commands, nothing else — for
// regular users AND for the admin (the admin's full list lives in
// ADMIN_COMMANDS below and is kept for a future restore). Every other
// command still works when typed; it is just not listed, hidden by default
// until the admin asks for it back.
const USER_COMMANDS = [
  { command: "start", description: "بدء استخدام القاموس" },
  { command: "keyboard", description: "لوحة مفاتيح قبطية لكتابة الكلمات" },
  { command: "learn", description: "تعلم اللغة القبطية من بوت منفصل" },
  { command: "learnhere", description: "تعلم اللغة القبطية هنا" },
  { command: "contact", description: "تواصل مع الإدارة" },
  { command: "random", description: "كلمة عشوائية" },
];
const ADMIN_COMMANDS = [
  ...USER_COMMANDS,
  { command: "admin", description: "لوحة تحكم الأدمن" },
  { command: "health", description: "فحص صحة البوت" },
  { command: "uptime", description: "مدة تشغيل البوت" },
  { command: "note", description: "ملاحظة خاصة للأدمن" },
  { command: "setwod", description: "ضبط كلمة اليوم" },
  { command: "feature", description: "مفاتيح تشغيل/إيقاف الميزات" },
  { command: "blacklist", description: "قائمة الكلمات المحظورة" },
  { command: "whitelist", description: "وضع القائمة البيضاء" },
  { command: "msg", description: "إرسال رسالة لمستخدم محدد" },
  { command: "integrity", description: "فحص سلامة القاموس" },
  { command: "topusers", description: "الأكثر نشاطًا" },
  { command: "livesearch", description: "عمليات البحث المباشرة" },
  { command: "livemon", description: "المراقبة المباشرة: تشغيل/إيقاف" },
  { command: "conversations", description: "المحادثات الأخيرة للمستخدمين" },
  { command: "userchat", description: "محادثة مستخدم: /userchat <id>" },
  { command: "adminaudit", description: "سجل إجراءات الأدمن" },
  { command: "slowmode", description: "الوضع البطيء العام" },
  { command: "clearcache", description: "مسح كل الكاش" },
  // ---- Extra admin pack (src/admin-extra.js) ----
  { command: "ping", description: "زمن استجابة البوت" },
  { command: "debug", description: "لقطة تشخيصية" },
  { command: "report", description: "تقرير إداري شامل" },
  { command: "syncstatus", description: "حالة مزامنة المستخدمين" },
  { command: "synctest", description: "اختبار اتصال الشيت" },
  { command: "usercount", description: "إحصاء المستخدمين" },
  { command: "growth", description: "نمو المستخدمين" },
  { command: "inactive", description: "المستخدمون الخاملون" },
  { command: "userlookup", description: "بحث عن مستخدم" },
  { command: "userdelete", description: "حذف مستخدم" },
  { command: "usernote", description: "ملاحظة عن مستخدم" },
  { command: "usernotes", description: "ملاحظات المستخدمين" },
  { command: "banlist", description: "قائمة المحظورين" },
  { command: "dicthealth", description: "صحة القاموس" },
  { command: "fieldreport", description: "امتلاء حقول القاموس" },
  { command: "randomword", description: "كلمة عشوائية" },
  { command: "copticdate", description: "تاريخ اليوم بالتقويم القبطي" },
  { command: "alphabet", description: "الحروف القبطية بأسمائها" },
  { command: "letterstats", description: "توزيع الكلمات على الحروف" },
  { command: "longest", description: "أطول الكلمات القبطية" },
  { command: "origins", description: "أصول الكلمات (قبطي/يوناني...)" },
  { command: "wordcount", description: "حجم القاموس وتغطية الصوت" },
  { command: "startswith", description: "تصفح الكلمات بـ /startswith <حرف>" },
  { command: "similar", description: "كلمات شقيقة بـ /similar <كلمة>" },
  { command: "translate", description: "كل التراجم بـ /translate <كلمة>" },
  { command: "vocab", description: "حزمة مفردات للدراسة" },
  { command: "guess", description: "لعبة خمّن الكلمة القبطية" },
  { command: "wordsearch", description: "بحث إداري في القاموس" },
  { command: "topwords", description: "أكثر الكلمات بحثًا" },
  { command: "misses", description: "كلمات بلا نتائج" },
  { command: "exportcsv", description: "تصدير القاموس CSV" },
  { command: "exportfull", description: "نسخة احتياطية شاملة" },
  { command: "schedule", description: "جدولة رسالة" },
  { command: "schedules", description: "الرسائل المجدولة" },
  { command: "unschedule", description: "إلغاء رسالة مجدولة" },
  { command: "cleanup", description: "تنظيف البيانات القديمة" },
  { command: "limits", description: "الحدود والإعدادات" },
  { command: "cacheinfo", description: "حالة الكاش" },
  { command: "newhelp", description: "أوامر الأدمن الإضافية" },
  { command: "selfcheck", description: "فحص ذاتي شامل" },
  { command: "statuspage", description: "نص حالة جاهز للنشر" },
  { command: "sheetdiff", description: "فرق التخزين والشيت" },
  { command: "syncwatch", description: "مراقبة المزامنة التلقائية" },
  { command: "digest", description: "الملخص الإداري اليومي" },
  { command: "announce", description: "إعلان بمعاينة" },
  { command: "backupauto", description: "نسخة احتياطية يومية" },
  { command: "maintplan", description: "صيانة مجدولة" },
  { command: "exportaudit", description: "تصدير سجل الإجراءات" },
  { command: "exporterrors", description: "تصدير سجل الأخطاء" },
  { command: "exportmisses", description: "تصدير الكلمات المفقودة" },
  { command: "exportbans", description: "تصدير المحظورين" },
  { command: "trace", description: "تتبّع مستخدم" },
  { command: "usertimeline", description: "خط زمني لمستخدم" },
  { command: "adminscore", description: "أداء فريق الإدارة" },
  { command: "wordaudit", description: "تدقيق كلمة" },
  { command: "gapfill", description: "تعبئة حقول ناقصة" },
  { command: "searchstats", description: "إحصاءات البحث" },
  { command: "search", description: "بحث في القاموس" },
  { command: "livewords", description: "الأكثر بحثًا الآن" },
  { command: "voicecoverage", description: "تغطية الأصوات" },
  { command: "a2help", description: "أوامر الحزمة الثانية" },
  { command: "proadmin", description: "لوحة تحكم احترافية تفاعلية" },
  { command: "prohelp", description: "أوامر الحزمة الاحترافية" },
  { command: "setrole", description: "تعيين صلاحية مستخدم" },
  { command: "roles", description: "عرض كل الصلاحيات" },
  { command: "myrole", description: "صلاحيتي الحالية" },
  { command: "targeted", description: "إعلان مستهدف بشرائح" },
  { command: "tickets", description: "قائمة تذاكر الدعم" },
  { command: "ticket", description: "الرد على تذكرة دعم" },
  { command: "ticketclose", description: "إغلاق تذكرة دعم" },
  { command: "support", description: "فتح تذكرة دعم" },
  { command: "alerts", description: "حالة التنبيهات الذكية" },
  { command: "weekly", description: "ملخص أسبوعي فوري" },
  { command: "securitylog", description: "سجل تدقيق الأمان" },
  { command: "exportsecurity", description: "تصدير سجل الأمان" },
  { command: "strings", description: "سلاسل الواجهة القابلة للتعديل" },
  { command: "setstring", description: "تعديل سلسلة واجهة" },
  { command: "resetstring", description: "إعادة سلسلة للافتراضي" },
  { command: "addpoints", description: "إضافة نقاط لمستخدم" },
  { command: "setpoints", description: "ضبط نقاط مستخدم" },
  { command: "leaderboard", description: "لوحة متصدرين النقاط" },
  { command: "badges", description: "شارات مستخدم" },
  { command: "antispam", description: "حالة وإعدادات مضاد السبام" },
  { command: "spamlist", description: "المستخدمون المُعلمون بالسبام" },
  { command: "spamclear", description: "مسح علامة سبام" },
  { command: "searchhistory", description: "سجل بحث مستخدم" },
  { command: "addevent", description: "إضافة حدث مجدول" },
  { command: "events", description: "قائمة الأحداث المجدولة" },
  { command: "delevent", description: "حذف حدث مجدول" },
  { command: "voicegaps", description: "كلمات بلا تسجيل صوتي" },
  { command: "rebuildvoice", description: "إعادة بناء صوت كلمة" },
  { command: "myref", description: "رابط الدعوة الخاص بي" },
  { command: "toptop", description: "أفضل الدعاة بالإحالات" },
  { command: "refinfo", description: "تفاصيل إحالات مستخدم" },
  { command: "report", description: "الإبلاغ عن مستخدم" },
  { command: "reports", description: "قائمة البلاغات المفتوحة" },
  { command: "reportclose", description: "إغلاق بلاغ" },
  { command: "rollout", description: "تدريج ميزة بنسبة مئوية" },
  { command: "rolloutallow", description: "سماح مستخدم بميزة" },
  { command: "rolloutdeny", description: "منع مستخدم من ميزة" },
  { command: "rollouts", description: "عرض تدريج الميزات" },
  { command: "teamnote", description: "إضافة ملاحظة للفريق" },
  { command: "teamnotes", description: "قائمة ملاحظات الفريق" },
  { command: "teamassign", description: "تعيين ملاحظة لمستخدم" },
  { command: "teamdone", description: "إكمال ملاحظة فريق" },
  { command: "maintadv", description: "جدولة صيانة متقدمة" },
  { command: "maintadvstatus", description: "حالة الصيانة المتقدمة" },
  { command: "maintadvcancel", description: "إلغاء الصيانة المتقدمة" },
  { command: "exitsupport", description: "إنهاء وضع محادثة الدعم" },
  { command: "mytickets", description: "تذاكر الدعم الخاصة بي" },
  { command: "retention", description: "احتفاظ وقمع المستخدمين" },
  { command: "ops", description: "حالة التشغيل والأخطاء" },
  { command: "menuadmin", description: "محرر القوائم والأزرار" },
  { command: "addmenu", description: "إنشاء قائمة جديدة" },
  { command: "addbutton", description: "إضافة زر إلى قائمة" },
  { command: "delmenu", description: "حذف قائمة: /delmenu <رقم|معرّف>" },
  { command: "delbutton", description: "حذف زر: /delbutton <قائمة> <زر>" },
  { command: "movebtn", description: "نقل زر: /movebtn <قائمة> <زر> <up|down>" },
  { command: "addvideo", description: "إضافة درس فيديو (عنوان ثم فيديو)" },
  { command: "videolist", description: "قائمة دروس الفيديو" },
  { command: "delvideo", description: "حذف درس فيديو: /delvideo <رقم|معرّف>" },
  // ---- Batch 6: أمان وأوامر إدارية جديدة ----
  { command: "2fa", description: "المصادقة الثنائية للأدمن" },
  { command: "password", description: "كلمة مرور إدارية إضافية" },
  { command: "unlock", description: "فتح جلسة إدارية بكلمة المرور" },
  { command: "lockdown", description: "قفل شامل للبوت (عدا الأدمن)" },
  { command: "purgeinactive", description: "حذف المستخدمين غير النشطين" },
  { command: "massdm", description: "رسالة خاصة لقائمة معرفات" },
  { command: "logchannel", description: "قناة سجلات الإدارة" },
  { command: "verifygate", description: "بوابة تحقق للمستخدمين الجدد" },
  { command: "captcha", description: "كابتشا للأعضاء الجدد" },
  { command: "ratewarn", description: "حد تحذير السبام" },
  { command: "welcomemedia", description: "وسائط ترحيب (رد على صورة/فيديو)" },
  { command: "welcomesticker", description: "ستيكر ترحيبي (رد على ستيكر)" },
  { command: "leavemsg", description: "رسالة مغادرة المجموعة" },
  { command: "setjoinmsg", description: "رسالة انضمام للمجموعة" },
  { command: "menueditor", description: "محرر أزرار القائمة المخصصة" },
  { command: "menu", description: "عرض القائمة المخصصة" },
  { command: "segment", description: "شرائح مستخدمين وإرسال مستهدف" },
  { command: "toptags", description: "أكثر الشرائح عضوية" },
  { command: "templateslib", description: "مكتبة القوالب المحفوظة" },
  { command: "setlang", description: "اللغة الافتراضية للمستخدمين الجدد" },
  { command: "donation", description: "سجل التبرعات" },
  { command: "setshortdesc", description: "الوصف القصير للبوت" },
  { command: "webhook", description: "معلومات Webhook" },
  { command: "envcheck", description: "فحص متغيرات البيئة (بدون قيم)" },
  { command: "dostat", description: "إحصائيات المخزن الدائم" },
  { command: "bottest", description: "رسالة اختبار" },
  { command: "dictversion", description: "إصدار وحجم القاموس" },
  { command: "sessionlist", description: "الجلسات والتدفقات النشطة" },
  { command: "kill", description: "إنهاء جلسة مستخدم معلقة" },
  { command: "resetsessions", description: "مسح كل الجلسات المعلقة" },
  { command: "broadcaststats", description: "إحصائيات آخر بث" },
];
const commandMenuReady = new Set();

// Coptic inline-keyboard composer: users tap letters to build a Coptic word,
// then tap "بحث". The composed word lives in the message text itself, so no
// extra storage is needed. Letters are exactly those used in the dictionary
// (the archaic ⲋ is omitted because it never appears in the data).
const KEYBOARD_WORD_PREFIX = "الكلمة: ";
const KEYBOARD_EMPTY = "—";
const JINKIM = "\u0300";
const KEYBOARD_MAX_WORD = 48;
const COPTIC_KEYBOARD_ROWS = [
  ["\u2C81", "\u2C83", "\u2C85", "\u2C87", "\u2C89", "\u2C8D", "\u2C8F"],
  ["\u2C91", "\u2C93", "\u2C95", "\u2C97", "\u2C99", "\u2C9B", "\u2C9D"],
  ["\u2C9F", "\u2CA1", "\u2CA3", "\u2CA5", "\u2CA7", "\u2CA9", "\u2CAB"],
  ["\u2CAD", "\u2CAF", "\u2CB1", "\u03E3", "\u03E5", "\u03E7", "\u03E9"],
  ["\u03EB", "\u03ED", "\u03EF"],
];
function copticKeyboardMarkup(reactMessageId = undefined) {
  const rows = COPTIC_KEYBOARD_ROWS.map((row) => row.map((ch) => ({ text: ch, callback_data: withReactId(`kb|${ch}`, reactMessageId) })));
  rows.push([{ text: "\u25CC\u0300 جِنكِيم", callback_data: withReactId("kb|j", reactMessageId) }]);
  rows.push([
    { text: "\u232B", callback_data: withReactId("kb|bs", reactMessageId) },
    { text: "\uD83D\uDDD1 مسح", callback_data: withReactId("kb|cl", reactMessageId) },
    { text: "\u2705 بحث", callback_data: withReactId("kb|go", reactMessageId) },
    { text: "\u274C إغلاق", callback_data: withReactId("kb|xx", reactMessageId) },
  ]);
  return { inline_keyboard: rows };
}
function keyboardComposerText(word) {
  const shown = word ? word : KEYBOARD_EMPTY;
  return `\u2328\uFE0F لوحة المفاتيح القبطية\nاضغط على الحروف لتكوين الكلمة، ثم اضغط \u2705 بحث.\n\n${KEYBOARD_WORD_PREFIX}${shown}\n\n\u232B حذف آخر حرف • \uD83D\uDDD1 مسح الكلمة • \u274C إغلاق`;
}
// The Coptic keyboard composer itself (same as /keyboard): the composer
// text with the letter buttons. The FAQ keyboard entry calls this
// directly instead of pointing at /keyboard.
async function openCopticKeyboard(env, chatId, messageId) {
  if (!await featureEnabled(env, "keyboard")) { await telegram(env, "sendMessage", { chat_id: chatId, text: "⌨️ لوحة المفاتيح القبطية معطلة حاليًا من قبل الأدمن." }); return; }
  await telegram(env, "sendMessage", { chat_id: chatId, text: keyboardComposerText(""), reply_markup: copticKeyboardMarkup(messageId) });
}
function extractKeyboardWord(text) {
  const line = String(text ?? "").split("\n").find((l) => l.startsWith(KEYBOARD_WORD_PREFIX));
  if (!line) return "";
  const word = line.slice(KEYBOARD_WORD_PREFIX.length).trim();
  return word === KEYBOARD_EMPTY ? "" : word;
}
async function handleKeyboardCallback(env, callback, action, ctx, reactMessageId = undefined) {
  const message = callback.message;
  if (!message?.chat?.id || !message?.message_id) return;
  const chatId = message.chat.id;
  const messageId = message.message_id;
  const current = extractKeyboardWord(message.text);
  const edit = (text, markup) => telegram(env, "editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    ...(markup ? { reply_markup: markup } : {}),
  });
  if (action === "xx") {
    await edit("تم إغلاق لوحة المفاتيح. أرسل /keyboard لفتحها مرة أخرى.", { inline_keyboard: [] });
    return;
  }
  if (action === "go") {
    if (!current) return;
    await edit(`\uD83D\uDD0E جارٍ البحث عن: ${current}`, { inline_keyboard: [] });
    await inBackground(ctx, sendSearch(env, chatId, current, 0, undefined, ctx, reactMessageId));
    return;
  }
  let next = current;
  if (action === "bs") next = current.slice(0, -1);
  else if (action === "cl") next = "";
  else if (action === "j") { if (current) next = current + JINKIM; else return; }
  else next = current + action;
  if (next.length > KEYBOARD_MAX_WORD) next = next.slice(0, KEYBOARD_MAX_WORD);
  const text = keyboardComposerText(next);
  if (text !== message.text) await edit(text, copticKeyboardMarkup(reactMessageId));
}
export async function ensureCommandMenu(env, userId) {
  const admin = isAdmin(env, userId);
  const key = admin ? "admin" : "user";
  if (commandMenuReady.has(key)) return;
  if (!admin) await migrateUserMenuHidden(env);
  // Both menus list exactly USER_COMMANDS (the six). The admin's full list
  // (ADMIN_COMMANDS) is kept in code for a future restore; admin commands
  // still work when typed, and /admin opens the dashboard.
  const payload = { commands: USER_COMMANDS, ...(admin ? { scope: { type: "chat", chat_id: Number(userId) } } : {}) };
  const result = await telegram(env, "setMyCommands", payload);
  if (result?.ok) commandMenuReady.add(key);
}
// One-time: when the 6-command menu first ships, unhide any of the six
// that the admin had hidden before, so the menu actually shows all six.
// Afterwards hides stick: /hidebutton command <name> hides a command from
// the side menu and from the /start commands list, until the admin shows it
// again with /showbutton. The marker makes this run exactly once.
async function migrateUserMenuHidden(env) {
  try {
    if (!env.USERS) return;
    const done = (await storeCall(env, { op: "get", key: "usermenu:v2:migrated" })).value;
    if (done) return;
    const hidden = await getHiddenUi(env, storeCall);
    const names = new Set(USER_COMMANDS.map((c) => String(c.command)));
    if (hidden?.command?.some((c) => names.has(c))) {
      await setHiddenUi(env, storeCall, { ...hidden, command: hidden.command.filter((c) => !names.has(c)) });
    }
    await storeCall(env, { op: "put", key: "usermenu:v2:migrated", value: true });
  } catch { /* never block the menu */ }
}
// Poller-only send pacing: Telegram allows ~30 messages/sec per bot and
// 1 message/sec per chat. The webhook path sends sequentially and never sets
// __sendThrottle, so it is unaffected. Takes are serialized through a queue
// so parallel updates cannot burst past the limits.
export function createSendThrottle() {
  const lastByChat = new Map();
  let lastGlobal = 0;
  let calls = 0;
  let queue = Promise.resolve();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return {
    get calls() { return calls; },
    resetCalls() { calls = 0; },
    take(chatId) {
      const run = queue.then(async () => {
        calls += 1;
        for (;;) {
          const now = Date.now();
          const globalWait = 40 - (now - lastGlobal);
          // Per chat: Telegram's documented limit is 1 msg/sec, but small
          // bursts are tolerated in practice (the webhook sends a 4-message
          // lesson back-to-back today with no 429s), so pace at 350ms: a
          // lesson still lands in ~1s instead of ~4s, while sustained spam
          // stays well under the limit.
          const lastChat = chatId == null ? 0 : (lastByChat.get(String(chatId)) ?? 0);
          const chatWait = 350 - (now - lastChat);
          const wait = Math.max(globalWait, chatWait, 0);
          if (wait <= 0) break;
          await sleep(wait);
        }
        const at = Date.now();
        lastGlobal = at;
        if (chatId != null) lastByChat.set(String(chatId), at);
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}

async function telegram(env, method, payload) {
  // Central UI-visibility filter: strip admin-hidden buttons/commands from
  // every outgoing payload before it reaches Telegram. Admin recipients always
  // see everything; user-scope setMyCommands (no scope) are filtered too.
  if (payload && typeof payload === "object") {
    try {
      const cid = payload.chat_id;
      const recipientIsAdmin = cid != null && adminIds(env).includes(String(cid));
      if (!recipientIsAdmin) {
        const hidden = await getHiddenUi(env, storeCall);
        if (method === "setMyCommands" && !payload.scope && Array.isArray(payload.commands)) {
          payload.commands = stripHiddenCommands(payload.commands, hidden);
        }
        const rm = payload.reply_markup;
        if (rm && typeof rm === "object") {
          if (Array.isArray(rm.keyboard)) rm.keyboard = stripHiddenReplyKeyboard(rm.keyboard, hidden);
          if (Array.isArray(rm.inline_keyboard)) rm.inline_keyboard = stripHiddenInlineKeyboard(rm.inline_keyboard, hidden);
        }
      }
    } catch {
      /* visibility filtering must never block a real send */
    }
  }
  // Poller pacing (see createSendThrottle): only the DO alarm sets
  // __sendThrottle, so the webhook path sends exactly as before.
  if (env.__sendThrottle) await env.__sendThrottle.take(payload?.chat_id);
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    console.error(`Telegram ${method} failed`, result.description ?? response.status);
    if (result?.error_code === 403 || response.status === 403) {
      await markUserBlocked(env, payload?.chat_id, result.description ?? "Telegram returned 403").catch(() => {});
    }
  }
  return result;
}

// Caption under the voice sent to the user: "<meaning>. <Coptic word>. <origin>. <gender>."
// The meaning is the one the user searched for (the whole meaning when they searched by Coptic/Latin text).
function voiceCaption(record, partIndex = -1, searchedWord = "") {
  const parts = splitMeaning(record?.meaning);
  const meaning = partIndex >= 0 && parts[partIndex] ? parts[partIndex] : parts.join("، ");
  const isCopticSearch = searchedWord === "" || scriptKind(normalize(searchedWord)) === "cop";
  const language = isCopticSearch ? "ar" : uiLanguage(searchedWord);
  const labels = UI_TEXT[language] ?? UI_TEXT.ar;
  const values = isCopticSearch
    ? [[UI_TEXT.ar.meaning, meaning], [UI_TEXT.ar.word, record?.coptic], [UI_TEXT.ar.origin, record?.origin], [UI_TEXT.ar.kind, record?.kind]]
    : [[labels.word, searchedWord || record?.coptic], [labels.meaning, record?.coptic], [labels.origin, localizedValue(record?.origin, language)], [labels.kind, localizedValue(record?.kind, language)]];
  return values.map(([label, value]) => `${label}: ${String(value ?? "").replace(/\s+/gu, " ").trim().replace(/\.+$/u, "")}`)
    .map((value) => String(value ?? "").replace(/\s+/gu, " ").trim().replace(/\.+$/u, ""))
    .filter(Boolean)
    .join(". ")
    .concat(".")
    .slice(0, 1000);
}

// Admin recordings are made once; users get them repeated (same count and pause as the generated voice).
// The repeated version is uploaded once, then Telegram's file_id is remembered per recording.
async function repeatedRecording(env, fileId) {
  const times = Number(env?.VOICE_REPEATS ?? 3);
  if (!(times > 1)) return { fileId };
  try {
    // In-memory repeated file_id first (populated after the first upload).
    const memRepeated = voiceFileIdCache.get(repeatedRecordingKey(fileId));
    if (memRepeated) return { fileId: memRepeated };
    if (env.USERS) {
      const cached = (await storeCall(env, { op: "get", key: repeatedRecordingKey(fileId) })).value;
      if (cached?.fileId) { rememberVoiceFileId(repeatedRecordingKey(fileId), cached.fileId); return { fileId: cached.fileId }; }
    }
    const info = await telegram(env, "getFile", { file_id: fileId });
    const filePath = info?.ok ? info.result?.file_path : null;
    if (!filePath) return { fileId };
    const response = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return { fileId };
    const original = await response.arrayBuffer();
    const repeated = repeatSingleWordOgg(original, { times, pauseMs: Number(env?.VOICE_REPEAT_PAUSE_MS ?? 700), requireMarker: false });
    if (repeated === original) return { fileId };
    return { audio: repeated, neural: true, repeatFor: fileId };
  } catch (error) {
    console.error("Repeating the recorded voice failed", error instanceof Error ? error.message : "unknown error");
    return { fileId };
  }
}

// Starts the lookup (admin recording) or speech generation right away, so it is ready when the text is sent.
function prepareWordVoice(env, record, media = null, { skipRecorded = false, ignoreCachedFileIds = false, voiceRepeats = null } = {}) {
  return (async () => {
    if (!skipRecorded && !ignoreCachedFileIds && env.USERS && record?.id != null) {
      const vKey = voiceKey(record.id);
      // In-memory recorded file_id first (no DO round-trip). A negative
      // answer is remembered briefly: a fresh recording appears within
      // the TTL, and saving/deleting a recording clears it outright.
      const memRecorded = voiceFileIdCache.get(vKey);
      if (memRecorded) return await repeatedRecording(env, memRecorded);
      const noRecAt = voiceNoRecording.get(vKey);
      if (noRecAt === undefined || Date.now() - noRecAt >= VOICE_NO_RECORDING_TTL_MS) {
        try {
          const saved = media ? { value: (await media).voice } : await storeCall(env, { op: "get", key: vKey });
          if (saved?.value?.fileId) {
            rememberVoiceFileId(vKey, saved.value.fileId);
            voiceNoRecording.delete(vKey);
            return await repeatedRecording(env, saved.value.fileId);
          }
          voiceNoRecording.set(vKey, Date.now());
        } catch (error) {
          console.error("Recorded voice lookup failed", error instanceof Error ? error.message : "unknown error");
        }
      }
    }
    if (record?.id != null) {
      // In-memory file_id cache first (no DO round-trip), then DO, then fetch.
      const nKey = neuralKey(record.id);
      const memNeural = voiceFileIdCache.get(nKey);
      if (memNeural) return { fileId: memNeural, neural: true };
      const cachedNeural = (!ignoreCachedFileIds && env.USERS)
        ? await storeCall(env, { op: "get", key: nKey }).then((r) => r.value).catch(() => null)
        : null;
      if (cachedNeural?.fileId) return { fileId: cachedNeural.fileId, neural: true };
      // Generated audio: fetch the prebuilt neural file from the audio branch.
      const voiceEnv = voiceRepeats ? { ...env, VOICE_REPEATS: voiceRepeats } : env;
      const neural = await fetchPrebuiltSpeech(voiceEnv, record).catch(() => null);
      if (neural && isSingleWordOgg(neural)) return { audio: neural, neural: true, wordId: record.id, cacheable: true };
      if (neural) return { audio: neural, neural: true, wordId: record.id, cacheable: false };
    }
    // No Google fallback: generated audio must come from the Polly Miguel
    // files published by GitHub Actions.
    return null;
  })();
}

// Text + voice travel as ONE Telegram message (voice with the result as its caption) when
// VOICE_CAPTION is not "off". Production (wrangler.jsonc) sets it "on"; the test suite's
// default env keeps "off" to exercise the two-message fallback path. Default is on.
const voiceCaptionMode = (env) => String(env?.VOICE_CAPTION ?? "on") !== "off";

// In-memory cache of Telegram file_ids for word voices (keyed by neuralKey). Avoids
// a Durable Object round-trip on every lookup; populated after each successful send. Capped.
const voiceFileIdCache = new Map();
function rememberVoiceFileId(key, fileId) {
  if (!key || !fileId) return;
  voiceFileIdCache.set(key, fileId);
  if (voiceFileIdCache.size > 6000) voiceFileIdCache.clear();
}
// Test isolation: the file_id memory is per isolate in production, but
// tests share the module across fresh stores — clear it between tests so
// one test's recording never leaks into another test's store.
export function resetVoiceFileIdCache() {
  voiceFileIdCache.clear();
  voiceNoRecording.clear();
}
// Words with no admin recording yet: the DO get that proves it is
// remembered briefly, so every search does not pay it again. A fresh
// recording appears within the TTL; saving or deleting a recording
// clears the entry outright (see the /record save + delete paths).
const VOICE_NO_RECORDING_TTL_MS = 60000;
const voiceNoRecording = new Map(); // voiceKey -> timestamp

// Telegram caps captions at 1024 characters; anything longer is truncated in the caption and
// the full text is sent immediately after the voice (never before it).
const CAPTION_MAX = 1024;
function captionFor(text) {
  const t = String(text ?? "");
  return t.length <= CAPTION_MAX ? t : `${t.slice(0, CAPTION_MAX - 1)}…`;
}

// Sends one prepared voice. `caption` is optional: when present the text and the voice travel
// as ONE Telegram message, so they appear at the same instant instead of as two separate updates.
async function sendPreparedVoice(env, chatId, record, prepared, partIndex = -1, searchedWord = "", caption = "", options = {}) {
  const chatText = String(caption ?? "").slice(0, CAPTION_MAX);
  // Show "recording voice…" in the chat right away so the user sees progress while the
  // audio is being prepared/fetched, instead of a silent pause.
  telegram(env, "sendChatAction", { chat_id: chatId, action: "upload_voice" }).catch(() => null);
  const voiceT0 = Date.now();
  let voice = await prepared;
  if (!voice) {
    // No audio at all for this word: never drop the answer, send the text so the user
    // knows the search worked and the voice is simply missing.
    if (options.textFallback) await telegram(env, "sendMessage", { chat_id: chatId, text: String(options.textFallback).slice(0, MAX_MESSAGE_LENGTH), parse_mode: "HTML" }).catch(() => null);
    return { ok: false, reason: "no-audio" };
  }
  if (voice.fileId) {
    const payload = { chat_id: chatId, voice: voice.fileId, ...(chatText ? { caption: chatText, parse_mode: "HTML" } : {}) };
    const result = await telegram(env, "sendVoice", payload);
    if (result?.ok) {
      const prepareMs = Date.now() - voiceT0;
      if (prepareMs > 300) console.log(JSON.stringify({ ev: "voice-slow", stage: "file-id", ms: prepareMs, word: String(record?.coptic ?? "").slice(0, 30) }));
      return { ok: true, fileId: voice.fileId, messageId: result.result?.message_id };
    }
    // A remembered file_id can become invalid (old build, deleted file). Try one fresh send below.
    console.error("sendVoice by file_id failed", result?.description ?? "unknown");
    voice = { ...voice, fileId: undefined };
    if (!voice.audio) {
      // ROOT-CAUSE FIX: an unusable cached file_id with no bytes in hand used to abandon
      // the voice SILENTLY (no message, no log with the word) — the user just saw text
      // with no audio even though the audio sources exist. Rebuild from the source
      // branches before giving up, and say so in the log.
      const rebuilt = await prepareWordVoice(env, record, null, { skipRecorded: true, ignoreCachedFileIds: true });
      if (rebuilt?.audio) voice = { ...rebuilt, fileId: undefined };
      if (!voice.audio) {
        console.error("sendVoice abandoned: file_id rejected and source fetch failed", { word: String(record?.coptic ?? "").slice(0, 30), reason: result?.description ?? "unknown" });
        return { ok: false, reason: result?.description ?? "file_id rejected and source fetch failed" };
      }
    }
  }
  const body = voice.audio;
  if (!body || !body.byteLength) return { ok: false, reason: "empty audio" };
  // The bytes are uploaded straight to Telegram: no redirect, no remote fetch, no silent failure.
  const mime = voice.neural || voice.human ? "audio/ogg" : "audio/mpeg";
  const filename = mime === "audio/ogg" ? "word.ogg" : "word.mp3";
  let lastError = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const form = new FormData();
      form.append("chat_id", String(chatId));
      if (chatText) { form.append("caption", chatText); form.append("parse_mode", "HTML"); }
      form.append("voice", new Blob([body], { type: mime }), filename);
      const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendVoice`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(20000),
      });
      const text = await response.text();
      let parsed = null;
      try { parsed = JSON.parse(text); } catch { parsed = null; }
      if (response.ok && parsed?.ok) {
        const sentId = parsed.result?.voice?.file_id;
        if (voice.repeatFor && env.USERS && sentId) {
          await storeCall(env, { op: "put", key: repeatedRecordingKey(voice.repeatFor), value: { fileId: sentId } }).catch(() => {});
          rememberVoiceFileId(repeatedRecordingKey(voice.repeatFor), sentId);
        } else if (voice.neural && voice.cacheable !== false && voice.wordId != null && env.USERS && sentId) {
          // Remember Telegram's file_id so this word is uploaded once, then reused forever.
          const fkey = neuralKey(voice.wordId);
          await storeCall(env, { op: "put", key: fkey, value: { fileId: sentId } }).catch(() => {});
          rememberVoiceFileId(fkey, sentId);
        } else if (sentId && voice.wordId != null) {
          rememberVoiceFileId(neuralKey(voice.wordId), sentId);
        }
        return { ok: true, fileId: sentId, messageId: parsed.result?.message_id };
      }
      lastError = parsed?.description || `HTTP ${response.status}`;
      if (response.status === 403) { await markUserBlocked(env, chatId, "sendVoice 403").catch(() => {}); return { ok: false, reason: "blocked" }; }
      // Rate limiting: Telegram tells us exactly how long to wait.
      if (response.status === 429) {
        const wait = Number(parsed?.parameters?.retry_after ?? 1) * 1000;
        await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 5000)));
        continue;
      }
      // 4xx other than 429 will not fix itself by retrying the same bytes.
      if (response.status >= 400 && response.status < 500) break;
    } catch (error) {
      lastError = error instanceof Error ? error.message : "unknown error";
    }
    await new Promise((resolve) => setTimeout(resolve, 250 * 2 ** attempt));
  }
  console.error("Voice send failed", { word: String(record?.coptic ?? "").slice(0, 30), reason: lastError });
  return { ok: false, reason: lastError };
}

async function sendWordVoice(env, chatId, record) {
  return sendPreparedVoice(env, chatId, record, prepareWordVoice(env, record));
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return btoa(binary);
}

// ---- Drive archive (Google Apps Script web app) ----
// Config comes from the APPS_SCRIPT_URL secret, or from /setdrive <url> (stored in the user store).
const DRIVE_CONFIG_KEY = "drive-config";
const ARCHIVE_CHAT_KEY = "archive-chat";
// Per-store cache slots for the two single-key configs below (same reason
// as userMemoByStore: a module-level singleton would leak one test's
// config into another's). invalidateAllCaches clears every slot created.
const perStoreCacheObjects = new Set();
const driveConfigCaches = new WeakMap();
const archiveChatCaches = new WeakMap();
function perStoreCache(map, env) {
  if (!env.USERS) return { value: null, at: 0 };
  let slot = map.get(env.USERS);
  if (!slot) { slot = { value: null, at: 0 }; map.set(env.USERS, slot); perStoreCacheObjects.add(slot); }
  return slot;
}
const SYNC_DRIVE_BATCH = 5;

async function driveConfig(env) {
  // An explicit admin /setdrive URL is an override; the repository secret is only the fallback.
  if (env.USERS) {
    const saved = await cachedDoGet(env, DRIVE_CONFIG_KEY, perStoreCache(driveConfigCaches, env), null);
    if (saved?.url) return saved;
  }
  return env.APPS_SCRIPT_URL ? { url: env.APPS_SCRIPT_URL } : null;
}

async function callAppsScript(config, payload) {
  const response = await fetch(config.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    redirect: "follow",
    signal: AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    // Apps Script answers with an HTML page when the deployment is missing, private or outdated.
    throw new Error(`Apps Script returned ${response.status} (not JSON): check Deploy > New version and "Anyone" access`);
  }
  if (!response.ok || !result.ok) throw new Error(result.error || `Apps Script failed: ${response.status}`);
  return result;
}

// Uploads one saved recording to Drive and remembers the link. Returns { ok, error }.
async function pruneLocalVoices(env, deletedIds) {
  if (!env.USERS) return { removed: 0 };
  const result = await storeCall(env, { op: "voiceDeleteIds", ids: deletedIds.map(String) });
  const removed = Number(result?.removed ?? 0);
  // Deleted recordings must not keep being served from the file_id
  // memory; the cache rebuilds from the DO on the next searches.
  if (removed) { voiceFileIdCache.clear(); voiceNoRecording.clear(); }
  return { removed };
}
async function reconcileDrive(env) {
  const config = await driveConfig(env);
  if (!config) return { ok: false, skipped: true };
  try {
    const result = await callAppsScript(config, { action: "sync" });
    const active = Array.isArray(result.active_ids) ? result.active_ids : [];
    const deletedIds = Array.isArray(result.deleted_ids) ? result.deleted_ids : [];
    const pruned = await pruneLocalVoices(env, deletedIds);
    return { ok: true, activeIds: active, deletedIds, removed: pruned.removed };
  } catch (error) {
    console.error("Drive reconciliation failed", error instanceof Error ? error.message : "unknown error");
    return { ok: false, error: error instanceof Error ? error.message : "unknown error" };
  }
}
async function deleteRemoteVoice(env, id) {
  return deleteRemoteVoices(env, { action: "delete", id });
}
async function deleteRemoteVoices(env, payload) {
  const config = await driveConfig(env);
  if (!config) return { ok: true, skipped: true };
  try { return await callAppsScript(config, { ...payload, by: { id: adminIds(env)[0] } }); }
  catch (error) { return { ok: false, error: error instanceof Error ? error.message : "unknown error" }; }
}
async function uploadVoiceToDrive(env, { id, record, fileId, duration, by, mimeType }) {
  const config = await driveConfig(env);
  if (!config) return { ok: false, error: "not configured" };
  try {
    const fileInfo = await telegram(env, "getFile", { file_id: fileId });
    const filePath = fileInfo?.ok ? fileInfo.result?.file_path : null;
    if (!filePath) throw new Error("Telegram did not return a file path");
    const audioResponse = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`, {
      signal: AbortSignal.timeout(15000),
    });
    if (!audioResponse.ok) throw new Error(`Telegram file download failed: ${audioResponse.status}`);
    const result = await callAppsScript(config, {
      action: "upload",
      id,
      word: record?.coptic ?? "",
      audio_base64: arrayBufferToBase64(await audioResponse.arrayBuffer()),
      mime_type: mimeType || "audio/ogg",
      file_id: fileId,
      duration: duration ?? "",
      by: by ?? null,
    });
    await storeCall(env, {
      op: "voicedrive",
      id,
      fileId,
      drive: { url: result.url ?? null, fileId: result.file_id ?? null, at: new Date().toISOString() },
    });
    return { ok: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    console.error("Voice archive failed", reason);
    return { ok: false, error: reason };
  }
}

// Runs work after the webhook has answered (so recording stays fast); in tests it is simply awaited.
async function inBackground(ctx, work) {
  if (ctx?.waitUntil) {
    ctx.waitUntil(work.catch((error) => console.error("Background task failed", error instanceof Error ? error.message : "unknown error")));
    return;
  }
  await work;
}

// New recordings are compressed by a GitHub Action (ffmpeg) before they reach Drive; the Action reports back to
// /voice-drive. Without the two secrets, or if GitHub refuses, the recording is uploaded directly as before.
const GITHUB_REPO = "abr429701-oss/coptic-dictionary-bot";

async function dispatchVoiceCompression(env, { id, record, fileId, duration, by, mimeType }) {
  if (!env.GITHUB_DISPATCH_TOKEN || !env.CALLBACK_SECRET) return false;
  try {
    if (!(await driveConfig(env))) return false;
    const response = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO || GITHUB_REPO}/dispatches`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": "coptic-dictionary-bot",
        "x-github-api-version": "2022-11-28",
      },
      body: JSON.stringify({
        event_type: "voice-recorded",
        client_payload: { id, word: record?.coptic ?? "", fileId, duration: duration ?? null, by: by ?? null, mimeType: mimeType || "audio/ogg" },
      }),
      signal: AbortSignal.timeout(10000),
    });
    return response.status === 204;
  } catch {
    return false;
  }
}

function sameSecret(a, b) {
  const left = new TextEncoder().encode(String(a));
  const right = new TextEncoder().encode(String(b));
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

async function archiveAndReport(env, chatId, job) {
  if (await dispatchVoiceCompression(env, job)) return;
  const outcome = await uploadVoiceToDrive(env, job);
  if (outcome.ok || outcome.error === "not configured") return;
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: `⚠️ تم حفظ التسجيل لكن تعذّر رفع «${job.record?.coptic ?? ""}» إلى درايف:\n${outcome.error}\nسيبقى في قائمة الانتظار، أرسل /syncdrive لإعادة المحاولة.`.slice(0, 1000),
  });
}

async function driveStatusText(env) {
  const config = await driveConfig(env);
  if (!config) {
    return "☁️ لم يتم ربط جوجل درايف بعد.\nأرسل: /setdrive رابط_السكريبت";
  }
  const sync = await reconcileDrive(env);
  const counts = await storeCall(env, { op: "voicepending", limit: 0 });
  const lines = [
    "☁️ <b>أرشيف جوجل درايف</b>",
    `✅ مرفوع: ${counts.uploaded}`,
    `⏳ في الانتظار: ${counts.pendingTotal}`,
    `🎙 إجمالي التسجيلات: ${counts.total}`,
    ...(sync.ok && sync.removed ? [`🧹 أزيلت من البوت بعد المصالحة: ${sync.removed}`] : []),
  ];
  try {
    const ping = await callAppsScript(config, { action: "ping" });
    lines.push("", `📁 الفولدر: <a href="${escapeHtml(ping.folder?.url ?? "")}">${escapeHtml(ping.folder?.name ?? "")}</a>`);
    lines.push(`📄 الشيت: ${escapeHtml(ping.sheet?.name ?? "")} — ورقة ${escapeHtml(ping.sheet?.tab ?? "Ban")}`);
  } catch (error) {
    lines.push("", `❌ تعذّر الاتصال بالسكريبت: ${escapeHtml(error instanceof Error ? error.message : "unknown error")}`);
  }
  if (counts.pendingTotal) lines.push("", "أرسل /syncdrive لرفع المتبقي.");
  return lines.join("\n");
}

async function syncPendingVoices(env, chatId, by) {
  const config = await driveConfig(env);
  if (!config) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "لم يتم ربط جوجل درايف بعد. استخدم /setdrive أولًا." });
    return;
  }
  const sync = await reconcileDrive(env);
  if (!sync.ok) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ تعذّرت مزامنة Drive/Sheet: ${sync.error ?? "unknown error"}` });
    return;
  }
  const batch = await storeCall(env, { op: "voicepending", limit: SYNC_DRIVE_BATCH });
  let uploaded = 0;
  let failure = "";
  for (const item of batch.pending) {
    const record = records[recordIndexById().get(item.id)];
    const outcome = await uploadVoiceToDrive(env, { id: item.id, record, fileId: item.fileId, duration: item.duration, by });
    if (outcome.ok) uploaded += 1;
    else {
      failure = outcome.error;
      break;
    }
  }
  const left = Math.max(0, batch.pendingTotal - uploaded);
  const lines = [`☁️ تمت المصالحة، وأزيل من البوت: ${sync.removed ?? 0}.`, `☁️ تم رفع ${uploaded} تسجيل.`, `⏳ المتبقي: ${left}`];
  if (failure) lines.push(`❌ توقف الرفع: ${failure}`);
  else if (left) lines.push("أرسل /syncdrive مرة أخرى لمتابعة الرفع.");
  else lines.push("🎉 كل التسجيلات مرفوعة.");
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n") });
}

async function setDriveConfig(env, message, argument) {
  const input = argument.trim();
  if (input.toLowerCase() === "reset") {
    await storeCall(env, { op: "put", key: DRIVE_CONFIG_KEY, value: null });
    invalidateCache(perStoreCache(driveConfigCaches, env));
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "تم حذف رابط /setdrive. سيستخدم البوت سرّ APPS_SCRIPT_URL إن كان مضبوطًا." });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: await driveStatusText(env), parse_mode: "HTML", disable_web_page_preview: true });
    return;
  }
  const url = input.split(/\s+/u)[0];
  if (!/^https:\/\/script\.google\.com\/(?:macros\/s\/[\w-]+|a\/[^/\s]+\/macros\/s\/[\w-]+)\/exec$/u.test(url ?? "")) {
    await telegram(env, "sendMessage", {
      chat_id: message.chat.id,
      text: "أرسل: /setdrive ثم رابط الويب آب المنتهي بـ exec",
    });
    return;
  }
  await storeCall(env, { op: "put", key: DRIVE_CONFIG_KEY, value: { url } });
  invalidateCache(perStoreCache(driveConfigCaches, env));
  await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "تم حفظ رابط درايف. جارٍ الاختبار…" });
  await telegram(env, "sendMessage", { chat_id: message.chat.id, text: await driveStatusText(env), parse_mode: "HTML", disable_web_page_preview: true });
}

async function findRecordByQuery(query, env) {
  const clean = String(query ?? "").trim();
  if (!clean) return null;
  const matches = await findMatches(clean, env);
  return records[matches[0]] ?? null;
}

function widenResultText(value, minimumWidth = 36) {
  const text = String(value ?? "");
  const currentWidth = Math.max(...text.split("\n").map((line) => [...line].length), 0);
  return currentWidth >= minimumWidth ? text : `${text}\n${"\u2007".repeat(minimumWidth - currentWidth)}`;
}
async function prepareSearch(env, chatId, query, page = 0, messageId = undefined, ctx = undefined, reactMessageId = undefined) {
  const cleanQuery = String(query ?? "").replace(/[\r\n]+/gu, " ").trim().slice(0, 160);
  const normalizedQuery = normalize(cleanQuery);
  const deliver = (payload) => messageId === undefined
    ? telegram(env, "sendMessage", { chat_id: chatId, ...payload })
    : telegram(env, "editMessageText", { chat_id: chatId, message_id: messageId, ...payload });

  if (normalizedQuery) {
    const kind = await detectScriptKind(env, normalizedQuery);
    const isShortQuery = [...normalizedQuery.replace(/\s+/gu, "")].length <= SHORT_QUERY_MAX;
    if (messageId === undefined && !isShortQuery) {
      const chain = await exactChain(env, kind, normalizedQuery);
      if (chain.length) return () => sendOption(env, chatId, chain, chain[0].index, 0, undefined, chainCallback(cleanQuery), cleanQuery, true, ctx, reactMessageId);
    }
    const words = await prefixWords(env, kind, normalizedQuery);
    if (words.length) {
      const view = renderWordSuggestions(cleanQuery, words, page, reactMessageId);
      return () => deliver({ text: view.text, parse_mode: "HTML", reply_markup: view.reply_markup });
    }
  }
  const matches = await findMatches(cleanQuery, env);
  if (!matches.length) {
    trackMiss(cleanQuery);
    // v2: "did you mean" — only on the no-result path, using local Levenshtein
    // suggestions from the bundled dictionary. Buttons reuse the existing s|<row> path.
    const suggestions = suggestSimilar(cleanQuery, 3);
    if (!suggestions.length) return () => deliver({ text: uiTextFor(cleanQuery).noResult });
    // The whole message follows the closest suggestion's language: a typo
    // matches nothing, so the query itself would classify as English by
    // default — the suggestion knows better. Coptic suggestions keep the
    // Arabic text (there is no Coptic UI text).
    const suggestionLang = suggestions[0]?.lang;
    const uiLang = ["en", "fr", "de"].includes(suggestionLang) ? suggestionLang : uiLanguage(cleanQuery);
    const ui = UI_TEXT[uiLang] ?? UI_TEXT.ar;
    const text = `${ui.noResult}\n\n${ui.didYouMean}`;
    const keyboard = suggestions.map((s) => [{ text: String(s.label).slice(0, 48), callback_data: withReactId(`s|${s.index}`, reactMessageId) }]);
    return () => deliver({ text, parse_mode: "HTML", reply_markup: { inline_keyboard: keyboard } });
  }
  if (matches.length > 1) {
    const view = renderSuggestions(cleanQuery, normalizedQuery, matches, page, reactMessageId);
    return () => deliver({ text: view.text, parse_mode: "HTML", reply_markup: view.reply_markup });
  }
  const matchIndex = matches[0];
  // Start the voice fetch here, not inside the closure below: prepareSearch
  // is already run in parallel with the user-registration round trip, so the
  // audio can be downloading while that finishes instead of only starting
  // after it. Only for real sends (messageId === undefined); edit cases never
  // send a voice, so they must not pay for a fetch.
  const singleOptions = meaningOptions(matchIndex, normalizedQuery);
  const singleSelected = singleOptions[0] ?? { index: matchIndex, part: matchedPartIndex(records[matchIndex], normalizedQuery) };
  const singleRecord = records[singleSelected.index];
  const singleResultLanguage = uiLanguage(normalizedQuery);
  const singleVoiceRecord = voiceRecordForSearch(singleRecord, normalizedQuery);
  const singleVoice = messageId === undefined
    ? prepareWordVoice(env, singleVoiceRecord, null, { skipRecorded: scriptKind(normalizedQuery) === "el", voiceRepeats: await voiceRepeatCount(env, chatId) })
    : null;
  return async () => {
    const options = singleOptions;
    const selected = singleSelected;
    const record = singleRecord;
    const resultLanguage = singleResultLanguage;
    const voiceRecord = singleVoiceRecord;
    const voice = singleVoice;
    const more = moreMeaning(options, matchIndex, 1, undefined, true, uiLanguage(normalizedQuery), reactMessageId);
    const text = widenResultText(`${formatRecord(record, selected.part, normalizedQuery)}${more.notice ?? ""}`).slice(0, MAX_MESSAGE_LENGTH);
    // One message: the voice carries the result as its caption, so the text and the audio can never
    // arrive separately. Long results (over the 1024-character caption cap) still fall back to a
    // separate text message, because Telegram cannot hold them in a caption.
    const audioEnabled = await featureEnabled(env, "audio");
    const autoVoice = audioEnabled ? await voiceAutoOn(env, chatId) : false;
    const captionMode = voiceCaptionMode(env); // on in production: voice+text travel as one message
    let voiceAttempted = false;
    if (captionMode && messageId === undefined && autoVoice) {
      voiceAttempted = true;
      // Caption capped at 1024 chars; longer results are truncated in the caption and the full
      // text is sent immediately AFTER the voice (never before it). Voice is prepared first;
      // sendChatAction=upload_voice shows a silent indicator while it is fetched.
      const caption = captionFor(text);
      const sent = await sendPreparedVoice(env, chatId, voiceRecord, voice, selected.part, normalizedQuery, caption, { textFallback: null });
      if (sent.ok) {
        // Attach the "next meaning" button to the voice message itself.
        if (more.reply_markup) {
          await telegram(env, "editMessageReplyMarkup", {
            chat_id: chatId,
            message_id: sent.messageId ?? undefined,
            reply_markup: more.reply_markup,
          }).catch(() => null);
        }
        if (text.length > CAPTION_MAX) {
          await telegram(env, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", ...(more.reply_markup ? { reply_markup: more.reply_markup } : {}) }).catch(() => null);
        }
        await reactHeartToUserMessage(env, chatId, reactMessageId);
        return { ok: true, result: { message_id: sent.messageId, caption } };
      }
      // Voice unavailable or failed: never block the user; fall through and deliver text now.
      if (sent.reason !== "no-audio") logError(env, new Error(`voice send failed: ${sent.reason ?? "unknown"}`), { where: "search-voice", word: String(record?.coptic ?? "").slice(0, 30) });
    }
    const response = await deliver({ text, parse_mode: "HTML", ...(more.reply_markup ? { reply_markup: more.reply_markup } : {}) });
    await reactHeartToUserMessage(env, chatId, reactMessageId);
    if (messageId === undefined && autoVoice && !voiceAttempted) await sendPreparedVoice(env, chatId, voiceRecord, voice, selected.part, normalizedQuery, "", { textFallback: null });
    return response;
  };
}

async function sendSearch(env, chatId, query, page = 0, messageId = undefined, ctx = undefined, reactMessageId = undefined) {
  const sendPrepared = await prepareSearch(env, chatId, query, page, messageId, ctx, reactMessageId);
  return sendPrepared();
}

// ❤️ on the user's message when a word card is shown (search result,
// /random, word_ deep link, /wod) — dictionary ONLY (user 2026-11-28:
// lessons and learning-video buttons no longer react, reversing the
// 2026-11-25 rule). NOTE: the user asked for ⏳ instead of ❤️, but ⏳ is
// NOT a valid Telegram reaction emoji (Bot API ReactionTypeEmoji list),
// so ❤️ stays until he picks another allowed emoji. Best-effort only:
// the card is always sent first, and a failed reaction never blocks or
// breaks the reply.
// reactMessageId is the USER's incoming message id. Callback paths (picks,
// meaning steps, keyboard search, page turns) carry it in the button's
// `~r<id>` suffix (see withReactId/splitReactId); buttons sent before
// that suffix existed carry none and simply don't react. Reply-keyboard
// taps carry it via followMenuHit -> handleMenuButton (callback.
// reactMessageId); real callback queries have none.
async function reactHeartToUserMessage(env, chatId, messageId) {
  if (!chatId || !messageId) return;
  try {
    await telegram(env, "setMessageReaction", {
      chat_id: chatId,
      message_id: messageId,
      reaction: [{ type: "emoji", emoji: "❤️" }],
    });
  } catch {
    /* a failed reaction must never break the reply */
  }
}

async function sendRecord(env, chatId, index, partIndex = -1, searchKey = "", reactMessageId = undefined) {
  if (searchKey) await detectScriptKind(env, searchKey);
  const options = searchKey && scriptKind(normalize(searchKey)) !== "cop"
    ? [{ key: String(index), index, part: -1 }]
    : meaningOptions(index, "", partIndex);
  await sendOption(env, chatId, options, index, 0, { index, part: partIndex }, undefined, searchKey, true, undefined, reactMessageId);
}

// Step n of the next-meaning button: shows meaning number `step` of the word's fixed list.
async function sendMeaningStep(env, chatId, baseIndex, firstPart, step, reactMessageId = undefined) {
  const options = meaningOptions(baseIndex, "", firstPart);
  if (!options[step]) return;
  // Send the word voice for each meaning too (same word, consistent with every other result path).
  await sendOption(env, chatId, options, baseIndex, step, undefined, undefined, "", true, undefined, reactMessageId);
}
async function sendOption(env, chatId, options, baseIndex, step, fallback = undefined, callbackFor = undefined, searchKey = "", sendVoice = true, ctx = undefined, reactMessageId = undefined) {
  if (searchKey) await detectScriptKind(env, searchKey);
  const selected = options[step] ?? fallback;
  const record = records[selected?.index];
  if (!record) return;
  lastLookup.set(String(chatId), { index: selected.index, coptic: String(record.coptic ?? "").slice(0, 60), meaning: String(record.meaning ?? "").slice(0, 60), at: new Date().toISOString() });
  const resultLanguage = uiLanguage(searchKey);
  const voiceRecord = voiceRecordForSearch(record, searchKey);
  const isGreekSearch = scriptKind(normalize(searchKey)) === "el";
  const voice = prepareWordVoice(env, voiceRecord, null, { skipRecorded: isGreekSearch, voiceRepeats: await voiceRepeatCount(env, chatId) });
  const more = moreMeaning(options, baseIndex, step + 1, callbackFor ?? (searchKey ? chainCallback(searchKey) : undefined), true, uiLanguage(searchKey), reactMessageId);
  const text = widenResultText(`${formatRecord(record, selected.part, searchKey)}${more.notice ?? ""}`).slice(0, MAX_MESSAGE_LENGTH);
  const wantVoice = sendVoice && await featureEnabled(env, "audio") && await voiceAutoOn(env, chatId);
  const captionMode = voiceCaptionMode(env); // on in production: voice+text travel as one message
  let voiceAttempted = false;
  if (wantVoice && captionMode) {
    voiceAttempted = true;
    // Voice is prepared first (silent upload_voice indicator), then voice+caption sent in
    // one request. Long captions are truncated and the full text is sent right after.
    const caption = captionFor(text);
    const sent = await sendPreparedVoice(env, chatId, voiceRecord, voice, selected.part, searchKey, caption, { textFallback: null });
    if (sent.ok) {
      if (more.reply_markup && sent.messageId) {
        await telegram(env, "editMessageReplyMarkup", { chat_id: chatId, message_id: sent.messageId, reply_markup: more.reply_markup }).catch(() => null);
      }
      if (text.length > CAPTION_MAX) {
        await telegram(env, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", ...(more.reply_markup ? { reply_markup: more.reply_markup } : {}) }).catch(() => null);
      }
      await reactHeartToUserMessage(env, chatId, reactMessageId);
      return;
    }
    if (sent.reason !== "no-audio") logError(env, new Error(`voice send failed: ${sent.reason ?? "unknown"}`), { where: "option-voice", word: String(record?.coptic ?? "").slice(0, 30) });
  }
  // Voice unavailable or failed: deliver the text immediately, never block.
  await telegram(env, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", ...(more.reply_markup ? { reply_markup: more.reply_markup } : {}) });
  await reactHeartToUserMessage(env, chatId, reactMessageId);
  if (wantVoice && !voiceAttempted) await sendPreparedVoice(env, chatId, voiceRecord, voice, selected.part, searchKey, "", { textFallback: text });
}

// Registered users live in one SQLite-backed Durable Object (no extra Cloudflare token permission needed).
export class UserStore {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    // Direct in-DO storage path: when bot logic runs inside this object (the
    // poller), storeCall skips the stub.fetch round trip and calls the
    // storage API directly, so chat costs zero Durable Object requests. The
    // Worker path never sets __directStore, so it keeps using the binding.
    this.directStore = {
      handle: async (payload) => {
        const res = await this.fetch(new Request("https://user-store/", { method: "POST", body: JSON.stringify(payload) }));
        return res.json();
      },
    };
    // Same env, plus the direct path (and the poller's send throttle): used
    // by alarm()/pollStep()/syncStep()/broadcastStep() instead of this.env.
    this.doEnv = { ...env, __directStore: this.directStore, __sendThrottle: createSendThrottle() };
    // Poller stats live in memory (no storage write per alarm); read them
    // via the "pollStats" store op.
    this.pollProcessed = 0;
    this.pollLastRun = 0;
    this.pollLastLagMs = null;
    this.pollOffset = null;
    this.pollLastOffsetPutAt = 0;
    // Detailed /usage: alarms + messages answered per UTC day. Kept in
    // memory and flushed to usage-poll:<day> at most every 10s (piggybacked
    // on the offset write budget); usageReport merges the live values so
    // a report generated mid-alarm is already accurate.
    this.pollDetailDay = "";
    this.pollDetail = null;
    this.pollLastDetailPutAt = 0;
    this.pollCtx = { waitUntil: (p) => { try { this.state.waitUntil(p); } catch { /* alarm already ending */ } } };
    // Run the one-time conversion before any request is served.
    state.blockConcurrencyWhile?.(() => this.migrateLegacyVoices());
  }

  // Recordings used to be stored as voice:<row number>, which breaks when rows move. Re-key them by word id.
  async migrateLegacyVoices() {
    const storage = this.state.storage;
    if (await storage.get("voice-ids-migrated")) return;
    const legacy = await storage.list({ prefix: "voice:" });
    for (const [key, value] of legacy) {
      const suffix = key.slice("voice:".length);
      if (/^\d+$/u.test(suffix)) {
        const id = records[Number(suffix)]?.id;
        if (id != null && !(await storage.get(voiceKey(id)))) await storage.put(voiceKey(id), value);
      }
      await storage.delete(key);
    }
    await storage.put("voice-ids-migrated", true);
  }

  async recipients(exclude = []) {
    const skip = new Set(exclude.map(String));
    const users = await this.state.storage.list({ prefix: "user:" });
    const ids = [];
    for (const [key, record] of users) {
      const id = key.slice("user:".length);
      if (!skip.has(id) && !record?.blocked) ids.push(id);
    }
    return ids;
  }

  // One page of the user sync. Returns the ms until the next sync step, or
  // null when no job exists. The job carries job.nextAt: alarm() wakes for
  // the poller every few seconds, so a sync page only runs when its own
  // pause has passed — the 25s pause between pages is a deliberate throttle
  // (Sheets + Telegram), not a suggestion.
  async syncStep() {
    const storage = this.state.storage;
    const env = this.doEnv;
    const job = await storage.get("sync:job");
    if (!job) return null;
    if (job.nextAt && Date.now() < job.nextAt) return job.nextAt - Date.now();
    delete job.nextAt;
    try {
      const cursor = (await storage.get(USERS_SYNC_CURSOR)) ?? null;
      const pageSize = 50;
      const listPage = await storage.list({ prefix: "user:", ...(cursor ? { startAfter: cursor } : {}), limit: pageSize });
      const items = [...listPage].map(([storedKey, record]) => ({
        key: storedKey,
        id: storedKey.slice("user:".length),
        record,
      }));
      if (!items.length) { await this.finishSync(job); return null; }
      const rows = [];
      for (let c = 0; c < items.length; c += 10) {
        const chunk = items.slice(c, c + 10);
        const chunkRows = await Promise.all(chunk.map(async (item) => {
          let record = item.record ?? {};
          if (!job.fast && !record.tgName && !record.username) {
            const chat = await telegram(env, "getChat", { chat_id: item.id }).catch(() => null);
            if (chat?.ok && chat.result) {
              record = { ...record, tgName: displayNameOrEmpty(chat.result), username: chat.result.username ?? "" };
              await saveUser(env, item.id, record).catch(() => null);
            }
          }
          return userSheetRow(item.id, record);
        }));
        rows.push(...chunkRows);
      }
      const outcome = await pushUsers(env, rows);
      if (!outcome.ok) {
        job.attempts = (job.attempts ?? 0) + 1;
        job.lastError = outcome.error ?? "push failed";
        if (job.attempts >= 6) {
          await storage.delete("sync:job");
          await telegram(env, "sendMessage", {
            chat_id: job.adminChat,
            text: `❌ أُوقفت المزامنة بعد ${job.attempts} محاولات: ${job.lastError}\nتم حفظ ${job.total ?? 0} مستخدم قبل التوقف. أصلح السبب ثم أرسل /syncusers.`,
          }).catch(() => null);
          return null;
        }
        const waitMs = Math.min(120000, 15000 * job.attempts);
        job.nextAt = Date.now() + waitMs;
        await storage.put("sync:job", job);
        if (job.attempts === 1) {
          await telegram(env, "sendMessage", {
            chat_id: job.adminChat,
            text: `⚠️ تعثّر رفع دفعة إلى الشيت (${job.lastError}). سأعيد المحاولة تلقائيًا بعد ${Math.round(waitMs / 1000)} ثانية من حيث توقفت.`,
          }).catch(() => null);
        }
        return waitMs;
      }
      job.total = (job.total ?? 0) + rows.length;
      job.rounds = (job.rounds ?? 0) + 1;
      job.attempts = 0;
      job.lastError = "";
      job.lastAt = new Date().toISOString();
      // `cursor` is not exposed by every storage implementation, so the next page continues after the last key.
      const nextCursor = items.length === pageSize ? items[items.length - 1].key : null;
      if (nextCursor) {
        await storage.put(USERS_SYNC_CURSOR, nextCursor);
        job.nextAt = Date.now() + 25000; // sync, pause ~25s, resume
        await storage.put("sync:job", job);
        if (job.rounds % 4 === 0) {
          await telegram(env, "sendMessage", {
            chat_id: job.adminChat,
            text: `⏳ مزامنة تلقائية: ${job.total} مستخدم حتى الآن (الجولة ${job.rounds})…`,
          }).catch(() => null);
        }
        return 25000;
      }
      await this.finishSync(job);
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      job.attempts = (job.attempts ?? 0) + 1;
      job.lastError = message;
      console.error("syncStep failed", message);
      // Always reschedule: a thrown error used to leave the job without an alarm, so the sync stopped for good.
      const delay = Math.min(120000, 20000 * job.attempts);
      job.nextAt = Date.now() + delay;
      await storage.put("sync:job", job).catch(() => null);
      return delay;
    }
  }

  async finishSync(job) {
    const storage = this.state.storage;
    await storage.delete(USERS_SYNC_CURSOR);
    await storage.delete("sync:job");
    await telegram(this.doEnv, "sendMessage", {
      chat_id: job.adminChat,
      text: `✅ اكتملت المزامنة التلقائية: ${job.total ?? 0} مستخدم في ${job.rounds ?? 0} جولة. تحقّق من تبويب "users" في الشيت.`,
    }).catch(() => null);
  }

  // Single scheduler for everything the DO wakes up for: sync pages,
  // broadcast batches and the poller share ONE pending alarm (a DO can only
  // have one), so each step reports its own next delay and alarm() wakes at
  // the earliest. A step that is not due yet (job.nextAt in the future)
  // reports the remaining wait without running.
  async alarm() {
    // NOTE: alarms are deliberately NOT counted in /usage. One alarm can
    // answer up to 100 updates, but a spaced-out message wakes its own
    // alarm — so counting alarms still made /usage climb ~1 per message
    // for the admin's spaced-out tests (seen 2026-11-14). /usage tracks
    // Worker requests only, and poller chat costs zero of those.
    // Alarms ARE tracked separately (usage-poll:<day>) for the detailed
    // /usage report — that is a diagnostic counter, not the billable one.
    await this.loadPollDetail();
    this.pollDetail.alarms += 1;
    let next = Infinity;
    try {
      const syncDelay = await this.syncStep();
      if (typeof syncDelay === "number" && syncDelay >= 0) next = Math.min(next, syncDelay);
      const bcDelay = await this.broadcastStep();
      if (typeof bcDelay === "number" && bcDelay >= 0) next = Math.min(next, bcDelay);
      const pollDelay = await this.pollStep();
      if (typeof pollDelay === "number" && pollDelay >= 0) next = Math.min(next, pollDelay);
    } catch (error) {
      // A throwing step must never kill the loop: retry after the error
      // backoff. The next alarm stops the loop by itself when nothing is
      // due (all steps return null, so next stays Infinity).
      console.error("alarm step failed, rescheduling after error backoff", error);
      next = Math.min(next, POLL_ERROR_MS);
    }
    await this.flushPollDetail();
    // Delay measured from when the steps finished (a broadcast batch sleeps
    // seconds between recipients); measuring from the start would schedule
    // the next wake in the past.
    if (next !== Infinity) await this.state.storage.setAlarm(Date.now() + next);
  }

  async loadPollDetail() {
    const today = utcDay();
    if (this.pollDetailDay === today && this.pollDetail) return;
    const stored = await this.state.storage.get(`usage-poll:${today}`);
    this.pollDetailDay = today;
    this.pollDetail = stored && typeof stored === "object"
      ? { alarms: Number(stored.alarms ?? 0), messages: Number(stored.messages ?? 0) }
      : { alarms: 0, messages: 0 };
  }

  async flushPollDetail() {
    const now = Date.now();
    if (!this.pollDetail || now - this.pollLastDetailPutAt < POLL_OFFSET_PUT_MIN_MS) return;
    await this.state.storage.put(`usage-poll:${this.pollDetailDay}`, this.pollDetail);
    this.pollLastDetailPutAt = now;
  }

  // Start the earliest due scheduled broadcast (FIFO by sendAt). A due job
  // waits while another broadcast is running — broadcastStep only calls
  // this when no "broadcast" job exists. Returns the started job, or null.
  async startDueScheduledBroadcast() {
    const storage = this.state.storage;
    const scheduled = (await storage.get(SCHEDULED_BROADCAST_KEY)) ?? [];
    if (!Array.isArray(scheduled) || !scheduled.length) return null;
    const now = Date.now();
    const due = scheduled
      .filter((j) => j && Number.isFinite(j.sendAt) && j.sendAt <= now)
      .sort((a, b) => a.sendAt - b.sendAt)[0];
    if (!due) return null;
    await storage.put(SCHEDULED_BROADCAST_KEY, scheduled.filter((j) => j !== due));
    const exclude = [...adminIds(this.doEnv), ...((await storage.get(OPTOUT_KEY)) ?? [])].map(String);
    const queue = await this.recipients(exclude);
    if (!queue.length) {
      await telegram(this.doEnv, "sendMessage", {
        chat_id: due.adminChat,
        text: `⏰ حان ميعاد الرسالة المجدولة «${due.label ?? "رسالة"}» لكن لا يوجد مستخدمون لإرسالها إليهم — تم إلغاؤها.`,
      }).catch(() => null);
      return null;
    }
    const job = {
      queue, total: queue.length, sent: 0, failed: 0, blocked: 0,
      fromChat: due.fromChat, messageId: due.messageId, poll: due.poll ?? null,
      adminChat: due.adminChat, scheduledId: due.id,
    };
    await storage.put("broadcast", job);
    return job;
  }

  // One broadcast batch. Returns the ms until the next batch, or null when
  // no broadcast is active. job.nextAt gates retries: Telegram's retry_after
  // must be respected even when the poller wakes sooner.
  async broadcastStep() {
    const storage = this.state.storage;
    const env = this.doEnv;
    let job = await storage.get("broadcast");
    if (!job) {
      // No broadcast running: start the earliest due scheduled broadcast
      // (FIFO by sendAt), or wake at the next scheduled send time.
      job = await this.startDueScheduledBroadcast();
      if (!job) {
        const scheduled = (await storage.get(SCHEDULED_BROADCAST_KEY)) ?? [];
        if (Array.isArray(scheduled) && scheduled.length) {
          const nextAt = Math.min(...scheduled.map((j) => Number(j?.sendAt)).filter(Number.isFinite));
          if (Number.isFinite(nextAt)) return Math.max(0, nextAt - Date.now());
        }
        return null;
      }
      // A scheduled job just started: the next alarm sends the first batch.
      return 100;
    }
    if (job.nextAt && Date.now() < job.nextAt) return job.nextAt - Date.now();
    delete job.nextAt;
    // Batch 4: broadcast pause/cancel control.
    const ctrl = (await storage.get("broadcast:control")) ?? { paused: false };
    if (ctrl.cancel) {
      await storage.delete("broadcast");
      await storage.delete("broadcast:control");
      await telegram(env, "sendMessage", { chat_id: job.adminChat, text: `🛑 تم إلغاء الإرسال الجماعي. تم إرسال ${job.sent} من ${job.total}.` });
      return null;
    }
    if (ctrl.paused) {
      job.nextAt = Date.now() + 15000;
      await storage.put("broadcast", job);
      return 15000;
    }
    const batch = job.queue.splice(0, BROADCAST_BATCH_SIZE);
    let delay = BROADCAST_BATCH_DELAY_MS;
    const perUserDelay = Number(await storage.get("bc:perUserDelay")) || BROADCAST_DEFAULT_PER_USER_DELAY_MS;
    for (let i = 0; i < batch.length; i += 1) {
      const id = batch[i];
      const recordFailure = (reason) => {
        job.failureReasons ??= {};
        const key = String(reason).replace(/\s+/gu, " ").slice(0, 180) || "Unknown Telegram error";
        if (Object.hasOwn(job.failureReasons, key) || Object.keys(job.failureReasons).length < 10) {
          job.failureReasons[key] = (job.failureReasons[key] ?? 0) + 1;
        } else {
          job.failureReasons["Other Telegram errors"] = (job.failureReasons["Other Telegram errors"] ?? 0) + 1;
        }
      };
      const retryTransient = (reason) => {
        const attempt = job.retryForId === id ? (job.retryCount ?? 0) + 1 : 1;
        if (attempt >= BROADCAST_MAX_TRANSIENT_RETRIES) {
          job.failed += 1;
          recordFailure(reason);
          job.retryForId = null;
          job.retryCount = 0;
          job.queue.unshift(...batch.slice(i + 1));
          return false;
        }
        job.retryForId = id;
        job.retryCount = attempt;
        job.lastError = String(reason).slice(0, 180);
        job.queue.unshift(...batch.slice(i));
        delay = Math.min(60000, 1000 * (2 ** attempt));
        return true;
      };
      let result;
      try {
        if (job.surveyId && job.poll) {
          // Survey broadcast: a fresh native poll per recipient (never a
          // copy), so percentages show live in each student's poll and
          // poll_answer can be tallied. Record poll_id -> survey and the
          // message id (for /pollclose) on success.
          result = await telegram(env, "sendPoll", { chat_id: id, ...job.poll });
          if (result?.ok && result.result?.poll?.id) {
            await storage.put(`survey:poll:${result.result.poll.id}`, job.surveyId);
            await storage.put(`survey:msg:${job.surveyId}:${id}`, result.result.message_id);
          }
        } else {
          result = await telegram(env, "copyMessage", {
            chat_id: id,
            from_chat_id: job.fromChat,
            message_id: job.messageId,
          });
          // copyMessage handles almost every Telegram message type. Re-create a native poll
          // only when Telegram rejects the copy (for example, a quiz poll whose answer key
          // cannot be copied). The poll is fresh for each recipient; previous votes cannot
          // be transferred by the Bot API.
          if (!result?.ok && result?.error_code !== 429 && result?.error_code === 400 && job.poll) {
            result = await telegram(env, "sendPoll", { chat_id: id, ...job.poll });
          }
        }
      } catch (error) {
        // Persist the successful prefix and retry transient network errors with backoff.
        const reason = error instanceof Error ? error.message : "Temporary network error";
        if (retryTransient(reason)) break;
        continue;
      }
      if (result?.ok) {
        job.sent += 1;
        if (job.retryForId === id) {
          job.retryForId = null;
          job.retryCount = 0;
        }
        await new Promise((r) => setTimeout(r, perUserDelay));
      } else if (result?.error_code === 429) {
        // Telegram asked us to slow down: put the rest back and wait.
        job.queue.unshift(...batch.slice(i));
        delay = ((result.parameters?.retry_after ?? 5) + 1) * 1000;
        break;
      } else if (Number(result?.error_code) >= 500) {
        const reason = String(result?.description ?? `Telegram error ${result.error_code}`);
        if (retryTransient(reason)) break;
        continue;
      } else {
        job.failed += 1;
        if (job.retryForId === id) {
          job.retryForId = null;
          job.retryCount = 0;
        }
        const reason = String(result?.description ?? `Telegram error ${result?.error_code ?? "unknown"}`).replace(/\s+/gu, " ").slice(0, 180);
        recordFailure(reason);
        // A 400 often means that this particular content cannot be copied. It does not
        // mean that the recipient blocked the bot, so never permanently exclude them for it.
        if (result?.error_code === 403) {
          const record = (await storage.get(`user:${id}`)) ?? {};
          await storage.put(`user:${id}`, { ...record, blocked: true });
          job.blocked = (job.blocked ?? 0) + 1;
        }
      }
    }
    if (job.queue.length) {
      job.nextAt = Date.now() + delay;
      await storage.put("broadcast", job);
      return delay;
    }
    await storage.delete("broadcast");
    await storage.delete("broadcast:control");
    const failureLines = Object.entries(job.failureReasons ?? {}).slice(0, 3)
      .map(([reason, count]) => `• ${count}× ${reason}`);
    await telegram(env, "sendMessage", {
      chat_id: job.adminChat,
      text: [
        "✅ اكتمل الإرسال الجماعي.",
        `وصلت إلى: ${job.sent}`,
        `تعذّر الإرسال: ${job.failed}`,
        `استُبعدت بسبب منع البوت (403): ${job.blocked ?? 0}`,
        `الإجمالي: ${job.total}`,
        ...(failureLines.length ? ["أمثلة لأسباب الفشل:", ...failureLines] : []),
      ].join("\n").slice(0, 3500),
    });
    return null;
  }

  // Poller: pull Telegram updates with getUpdates and answer them from
  // inside this DO (in-memory dictionary + direct storage), so chat costs
  // ~0 Worker requests and ~0 Durable Object requests. Gated on the
  // "poller" feature flag (/feature poller on) — off by default, so the
  // webhook keeps working until the cutover. Returns the ms until the next
  // alarm, or null when disabled.
  async pollStep() {
    const storage = this.state.storage;
    await this.loadPollDetail();
    const flags = (await storage.get(FEATURE_FLAGS_KEY)) ?? {};
    if (flags?.poller !== true) return null;
    const env = this.doEnv;
    const offset = this.pollOffset ?? (await storage.get(POLL_OFFSET_KEY)) ?? 0;
    let result;
    try {
      // While a broadcast is active, don't long-poll: its batches drain one
      // per alarm, and a 50s wait between batches would stall a broadcast
      // for hours. Otherwise long-poll so replies start instantly.
      const broadcastActive = (await storage.get("broadcast")) != null;
      const timeout = broadcastActive ? 0 : POLL_LONG_TIMEOUT_S;
      result = await telegram(env, "getUpdates", { offset, limit: 100, timeout, allowed_updates: ["message", "callback_query", "inline_query", "poll_answer"] });
    } catch {
      return POLL_ERROR_MS;
    }
    if (!result?.ok || !Array.isArray(result.result)) {
      if (result?.error_code === 409) console.error("Poller: getUpdates 409 — the webhook is still registered; delete it to start polling");
      return POLL_ERROR_MS;
    }
    const updates = result.result;
    if (!updates.length) return POLL_IDLE_MS;
    this.doEnv.__sendThrottle.resetCalls();
    // Chats in parallel (4 at a time), updates within a chat strictly in
    // order. A failed update is logged and skipped — never retried — the
    // same philosophy as the webhook, which answers 200 even when handling
    // fails, so one poison update can never stall the queue.
    const byChat = new Map();
    for (const update of updates) {
      const chatId = this.pollChatId(update);
      if (!byChat.has(chatId)) byChat.set(chatId, []);
      byChat.get(chatId).push(update);
    }
    const groups = [...byChat.values()];
    const t0 = Date.now();
    for (let i = 0; i < groups.length; i += 4) {
      await Promise.all(groups.slice(i, i + 4).map(async (group) => {
        for (const update of group) {
          try {
            // Count on receipt, before processing: a /usage report generated
            // while handling this very update must already include it.
            if (this.pollDetail) this.pollDetail.messages += 1;
            await this.processPollUpdate(update, env);
            this.pollProcessed += 1;
          } catch (error) {
            // logError is synchronous (in-memory log, flushed later); a
            // throw here must never break the batch.
            logError(env, error, { where: "poll", update_id: update.update_id ?? null });
          }
        }
      }));
    }
    const lastId = updates[updates.length - 1].update_id;
    if (typeof lastId === "number") {
      this.pollOffset = lastId + 1;
      // Persist the offset at most every 10s: a crash replays at most ~10s
      // of updates (a few duplicate replies), and the row-write budget
      // stays far under the 100k/day cap.
      if (Date.now() - this.pollLastOffsetPutAt >= POLL_OFFSET_PUT_MIN_MS) {
        await storage.put(POLL_OFFSET_KEY, this.pollOffset);
        this.pollLastOffsetPutAt = Date.now();
      }
    }
    this.pollLastRun = Date.now();
    const oldest = updates[0];
    const oldestAt = (oldest.message?.date ?? oldest.callback_query?.message?.date ?? 0) * 1000;
    if (oldestAt) this.pollLastLagMs = t0 - oldestAt;
    console.log(JSON.stringify({ ev: "poll", updates: updates.length, ms: Date.now() - t0, lag_ms: this.pollLastLagMs ?? null, offset: this.pollOffset }));
    if (updates.length >= 100) return POLL_DRAIN_MS;
    return POLL_BUSY_MS;
  }

  pollChatId(update) {
    return update.message?.chat?.id
      ?? update.callback_query?.message?.chat?.id
      ?? update.callback_query?.from?.id
      ?? update.inline_query?.from?.id
      ?? update.poll_answer?.user?.id
      ?? "unknown";
  }

  async processPollUpdate(update, env) {
    // NOTE: answering a message is NOT counted in /usage. The counter
    // tracks Worker requests only; poller chat costs zero of those, so
    // counting per message made /usage climb with every chat even though
    // chat costs ~0 Worker requests — exactly what the admin saw on
    // 2026-11-14. Messages ARE counted separately (usage-poll:<day>)
    // for the detailed /usage report.
    activeEnv = env;
    await handleUpdate(update, env, this.pollCtx);
  }

  async fetch(request) {
    const body = await request.json();
    const { op, key, value, userId, input, kb, exclude, fromChat, messageId, poll, surveyId, id, fileId, drive, limit, profile, cursor, language, ids, detail } = body;
    const storage = this.state.storage;
    if (op === "get") return Response.json({ value: (await storage.get(key)) ?? null });
    if (op === "pollStats") {
      const flags = (await storage.get(FEATURE_FLAGS_KEY)) ?? {};
      return Response.json({
        enabled: flags?.poller === true,
        offset: this.pollOffset ?? (await storage.get(POLL_OFFSET_KEY)) ?? 0,
        processed: this.pollProcessed ?? 0,
        lastRun: this.pollLastRun ?? 0,
        lastLagMs: this.pollLastLagMs ?? null,
      });
    }
    if (op === "pollkick") {
      // Start (or heal) the alarm loop. getAlarm returns the pending alarm
      // time, or null when none is scheduled. When one is already pending
      // the loop is alive — alarm() reschedules itself — so this is a
      // no-op, and calling it twice never stacks alarms.
      const pending = typeof storage.getAlarm === "function" ? await storage.getAlarm().catch(() => null) : null;
      if (pending == null) await storage.setAlarm(Date.now() + 100);
      return Response.json({ kicked: pending == null });
    }
    if (op === "put") {
      await storage.put(key, value);
      return Response.json({ ok: true });
    }
    if (op === "delete") {
      await storage.delete(key);
      return Response.json({ ok: true });
    }
    if (op === "claimTick") {
      // Atomic per-tick mutex for the mass-send ticks (campaigns and
      // events). The DO runs one fetch at a time, so this get+put is
      // atomic: the first isolate to claim a name owns that send until
      // the TTL passes; every other isolate skips instead of sending
      // the same batch twice. key: claim name; value: { ttlMs }.
      // TTL (45 s) exceeds one batch of sends but stays under the
      // 60 s per-isolate tick throttle, so progress never stalls long.
      const claimKey = `tickclaim:${key}`;
      const ttlMs = Number(value?.ttlMs ?? 45000);
      const prev = await storage.get(claimKey);
      const now = Date.now();
      if (prev && typeof prev === "object" && now - Number(prev.at ?? 0) < ttlMs) {
        return Response.json({ claimed: false });
      }
      await storage.put(claimKey, { at: now });
      return Response.json({ claimed: true });
    }
    if (op === "deleteUser") {
      // /userdelete: remove the user and keep the users:total counter exact.
      const existed = await storage.delete(`user:${userId}`);
      if (existed) {
        const total = await storage.get("users:total");
        if (typeof total === "number") await storage.put("users:total", Math.max(0, total - 1));
      }
      return Response.json({ ok: true, deleted: !!existed });
    }
    // G3: atomic append ops — one RPC does the whole read-modify-write
    // inside the DO, instead of the Worker paying a get + a put per key
    // (and losing buffered data when the put failed after the buffer was
    // cleared). The Worker keeps only what it already sent; entries
    // tracked while the RPC is in flight stay buffered for the next flush.
    if (op === "donateAppend") {
      // /donate usage tracking (2026-12-10): one RPC appends a hit to
      // the `donate:hits` list, capped at the last DONATE_HITS_MAX
      // entries — the read-modify-write happens inside the DO, so two
      // concurrent appends cannot lose each other. value: one
      // normalized hit {platform, event, code, name, detail, ts}.
      const hit = value && typeof value === "object" && !Array.isArray(value) ? value : null;
      if (!hit) return Response.json({ ok: false });
      const previous = (await storage.get(DONATE_HITS_KEY)) ?? [];
      const list = Array.isArray(previous) ? previous : [];
      await storage.put(DONATE_HITS_KEY, [...list, hit].slice(-DONATE_HITS_MAX));
      return Response.json({ ok: true });
    }
    if (op === "historyAppend") {
      // value: { [userId]: entries[] } — per-user history:<id> keys
      // (capped), replacing the one global history:snapshot for all users.
      const histories = value && typeof value === "object" ? value : {};
      for (const [uid, entries] of Object.entries(histories)) {
        if (!Array.isArray(entries) || !entries.length) continue;
        const hkey = `history:${uid}`;
        const previous = (await storage.get(hkey)) ?? [];
        await storage.put(hkey, [...previous, ...entries].slice(-USER_HISTORY_MAX));
      }
      return Response.json({ ok: true });
    }
    if (op === "convAppend") {
      // value: { convs: { [userId]: entries[] }, actives: { [userId]: { name, at, count } } }
      const convs = value?.convs && typeof value.convs === "object" ? value.convs : {};
      const actives = value?.actives && typeof value.actives === "object" ? value.actives : {};
      for (const [uid, entries] of Object.entries(convs)) {
        if (!Array.isArray(entries) || !entries.length) continue;
        const ckey = `conv:${uid}`;
        const previous = (await storage.get(ckey)) ?? [];
        await storage.put(ckey, [...previous, ...entries].slice(-CONV_MAX_PER_USER));
      }
      if (Object.keys(actives).length) {
        const activeKey = "conv:active";
        const prevActive = (await storage.get(activeKey)) ?? {};
        for (const [uid, info] of Object.entries(actives)) {
          prevActive[String(uid)] = { name: info?.name, at: info?.at ? new Date(info.at).toISOString() : new Date().toISOString(), count: (prevActive[String(uid)]?.count ?? 0) + (info?.count ?? 0) };
        }
        const sorted = Object.entries(prevActive).sort((a, b) => new Date(b[1].at) - new Date(a[1].at)).slice(0, CONV_ACTIVE_MAX);
        await storage.put(activeKey, Object.fromEntries(sorted));
      }
      return Response.json({ ok: true });
    }
    if (op === "analyticsAdd") {
      // value: { searches, commands, inline, topWords: { word: count } }
      const delta = value && typeof value === "object" ? value : {};
      const previous = (await storage.get("analytics:snapshot")) ?? { searches: 0, commands: 0, inline: 0, topWords: [] };
      const mergedTop = new Map(previous.topWords ?? []);
      for (const [word, count] of Object.entries(delta.topWords ?? {})) mergedTop.set(word, (mergedTop.get(word) ?? 0) + Number(count ?? 0));
      const merged = {
        searches: (previous.searches ?? 0) + (delta.searches ?? 0),
        commands: (previous.commands ?? 0) + (delta.commands ?? 0),
        inline: (previous.inline ?? 0) + (delta.inline ?? 0),
        topWords: [...mergedTop.entries()].sort((a, b) => b[1] - a[1]).slice(0, 100),
        updatedAt: new Date().toISOString(),
      };
      await storage.put("analytics:snapshot", merged);
      return Response.json({ ok: true });
    }
    if (op === "auditAppend") {
      const entries = Array.isArray(value) ? value : [];
      const previous = (await storage.get("auditlog:recent")) ?? [];
      await storage.put("auditlog:recent", [...previous, ...entries].slice(-AUDIT_MAX_MEMORY));
      return Response.json({ ok: true });
    }
    if (op === "errorAppend") {
      const entries = Array.isArray(value) ? value : [];
      const previous = (await storage.get("errors:recent")) ?? [];
      await storage.put("errors:recent", [...previous, ...entries].slice(-ERROR_LOG_MAX));
      return Response.json({ ok: true });
    }
    if (op === "gamifyAdd") {
      // value: { [userId]: { points, streak, lastDay, name } }
      const scores = value && typeof value === "object" ? value : {};
      const previous = (await storage.get("gamify:scores")) ?? {};
      for (const [uid, e] of Object.entries(scores)) {
        const prev = previous[uid] ?? { points: 0, streak: 0, lastDay: "" };
        previous[uid] = { points: (prev.points ?? 0) + (e?.points ?? 0), streak: Math.max(prev.streak ?? 0, e?.streak ?? 0), lastDay: e?.lastDay || prev.lastDay, name: e?.name || prev.name };
      }
      await storage.put("gamify:scores", previous);
      return Response.json({ ok: true });
    }
    if (op === "historyUserIds") {
      // User ids that have per-user search history (for the maintenance
      // user-recovery scan). The old history:snapshot key also matches
      // the prefix and is excluded.
      const keys = await storage.list({ prefix: "history:" });
      const ids = [...keys.keys()].map((k) => k.slice("history:".length)).filter((id) => id !== "snapshot");
      return Response.json({ ids });
    }
    if (op === "register") {
      // Atomic "first contact" check so two quick messages never announce the same user twice.
      const existing = await storage.get(`user:${userId}`);
      const username = profile?.username ?? "";
      const tgName = profile?.tgName ?? "";
      if (!existing) {
        const firstSeen = new Date().toISOString();
        const created = { firstSeen, lastSeen: firstSeen, ...(username ? { username } : {}), ...(tgName ? { tgName } : {}) };
        await storage.put(`user:${userId}`, created);
        // Durable user counter: the old code listed ALL users on every
        // first contact just to print the total in the join notice. The
        // counter is incremented here; when it is missing (first run
        // after this change) it is computed once from the full list and
        // then kept incrementally (bulk import bumps it, purges and
        // /userdelete decrement it). Two first contacts racing through
        // the same await can undercount by one — cosmetic only (the
        // number feeds the join notice), and far cheaper than a list
        // scan on every registration.
        let total = await storage.get("users:total");
        if (typeof total !== "number") total = (await storage.list({ prefix: "user:" })).size;
        else total += 1;
        await storage.put("users:total", total);
        return Response.json({ created: true, user: created, total });
      }
      let user = existing.blocked ? { ...existing, blocked: false, blockedAt: undefined, blockedReason: undefined } : existing;
      let changed = user !== existing;
      if (profile && (username !== (existing.username ?? "") || tgName !== (existing.tgName ?? ""))) {
        user = { ...user, username, tgName };
        changed = true;
      }
      // Remember activity (hourly granularity) so the admin can list idle users without a write per message.
      const lastSeenAt = user.lastSeen ? Date.parse(user.lastSeen) : 0;
      if (!Number.isFinite(lastSeenAt) || Date.now() - lastSeenAt > 3600000) {
        user = { ...user, lastSeen: new Date().toISOString() };
        changed = true;
      }
      if (user !== existing) await storage.put(`user:${userId}`, user);
      return Response.json({ created: false, user, changed });
    }
    if (op === "bulk_import_users") {
      const list = Array.isArray(ids) ? ids.map(String).filter((id) => /^\d{5,}$/.test(id)) : [];
      const now = new Date().toISOString();
      // One list call instead of N sequential gets; then parallel puts.
      const existingList = await storage.list({ prefix: "user:" });
      const existingIds = new Set([...existingList.keys()].map((k) => k.slice("user:".length)));
      const fresh = list.filter((id) => !existingIds.has(id));
      const skipped = list.length - fresh.length;
      await Promise.all(fresh.map((id) => storage.put(`user:${id}`, { firstSeen: now, imported: true })));
      if (fresh.length) {
        let total = await storage.get("users:total");
        if (typeof total !== "number") total = (await storage.list({ prefix: "user:" })).size;
        else total += fresh.length;
        await storage.put("users:total", total);
      }
      return Response.json({ imported: fresh.length, skipped, total: list.length });
    }
    if (op === "userpage") {
      const size = limit ?? 40;
      const page = await storage.list({ prefix: "user:", ...(cursor ? { startAfter: cursor } : {}), limit: size });
      const users = [...page].map(([storedKey, record]) => ({ key: storedKey, id: storedKey.slice("user:".length), record }));
      return Response.json({ users, next: users.length === size ? users.at(-1).key : null });
    }
    if (op === "usage") {
      // Request counter per UTC day (flushed in batches by the Worker so it stays cheap).
      const dayKey = `usage:${profile?.day ?? id}`;
      const day = String(profile?.day ?? id);
      const total = ((await storage.get(dayKey)) ?? 0) + Number(limit ?? 0);
      await storage.put(dayKey, total);
      // Detailed breakdown (Worker requests by endpoint kind) for /usage.
      const detailByPath = detail?.byPath ?? {};
      if (Object.keys(detailByPath).length) {
        const detailKey = `usage-detail:${day}`;
        const prev = (await storage.get(detailKey)) ?? {};
        const byPath = { ...(prev.byPath ?? {}) };
        for (const [kind, count] of Object.entries(detailByPath)) byPath[kind] = (byPath[kind] ?? 0) + Number(count ?? 0);
        await storage.put(detailKey, { byPath });
      }
      if (total === Number(limit ?? 0)) {
        // First write of a new day: forget counters older than 40 days.
        const old = [...(await storage.list({ prefix: "usage:" })).keys()].sort().slice(0, -40);
        for (const oldKey of old) await storage.delete(oldKey);
        for (const prefix of ["usage-detail:", "usage-poll:"]) {
          const oldDetail = [...(await storage.list({ prefix })).keys()].sort().slice(0, -40);
          for (const oldKey of oldDetail) await storage.delete(oldKey);
        }
      }
      const alertKey = `usage-alert:${day}`;
      const alerted = (await storage.get(alertKey)) ?? 0;
      const level = USAGE_ALERT_LEVELS.filter((threshold) => total >= threshold).at(-1) ?? 0;
      if (level > alerted) {
        await storage.put(alertKey, level);
        return Response.json({ total, alert: level });
      }
      return Response.json({ total });
    }
    if (op === "usageReport") {
      const all = await storage.list({ prefix: "usage:" });
      const days = [...all].map(([storedKey, count]) => ({ day: storedKey.slice("usage:".length), count }))
        .sort((a, b) => (a.day < b.day ? 1 : -1));
      // Detailed /usage: Worker breakdown (flushed) + poller counters.
      // The poll counters also merge the DO's in-memory values: the report
      // can be generated mid-alarm, before the throttled storage flush.
      const today = utcDay();
      const storedDetail = (await storage.get(`usage-detail:${today}`)) ?? {};
      const storedPoll = (await storage.get(`usage-poll:${today}`)) ?? {};
      const livePoll = (this.pollDetailDay === today && this.pollDetail) ? this.pollDetail : null;
      const poll = {
        alarms: Math.max(Number(storedPoll.alarms ?? 0), Number(livePoll?.alarms ?? 0)),
        messages: Math.max(Number(storedPoll.messages ?? 0), Number(livePoll?.messages ?? 0)),
      };
      const flags = (await storage.get(FEATURE_FLAGS_KEY)) ?? {};
      return Response.json({ days: days.slice(0, Number(limit ?? 8)), detail: { byPath: storedDetail.byPath ?? {} }, poll, pollerOn: flags?.poller === true });
    }
    if (op === "voiceClaim") {
      const user = (await storage.get(`user:${userId}`)) ?? {};
      const currentId = user.voiceRec?.id ?? records[Number(user.voiceRec?.index)]?.id;
      if (String(currentId) !== String(id)) return Response.json({ claimed: false, currentId: currentId ?? null });
      const { voiceRec, ...rest } = user;
      await storage.put(`user:${userId}`, { ...rest, voiceBusy: { id, at: new Date().toISOString() } });
      return Response.json({ claimed: true });
    }
    if (op === "adminStats") {
      // One voice scan: VOICE_PREFIX is "voiceid:", so the old code
      // listed the same prefix twice (voiced + pending were identical).
      const [users, voices] = await Promise.all([
        storage.list({ prefix: "user:" }),
        storage.list({ prefix: VOICE_PREFIX }),
      ]);
      let pendingUploads = 0;
      let blocked = 0;
      for (const [, value] of voices) if (!value?.drive) pendingUploads += 1;
      for (const [, value] of users) if (value?.blocked === true) blocked += 1;
      return Response.json({ users: users.size, voices: voices.size, pendingUploads, blocked });
    }
    // v2: retention + funnel, computed inside the DO from stored user records
    // (firstSeen/lastSeen are ISO strings), search history and gamify scores.
    // Search history lives in per-user history:<id> keys (G3); the old
    // global history:snapshot is kept as a fallback for unmigrated users.
    if (op === "retention") {
      const now = Date.now();
      const day = 86400000;
      const users = await storage.list({ prefix: "user:" });
      const historyKeys = await storage.list({ prefix: "history:" });
      const legacyHistory = (await storage.get("history:snapshot")) ?? {};
      const searchedIds = new Set([...historyKeys.keys()].map((k) => k.slice("history:".length)).filter((id) => id !== "snapshot"));
      for (const [id, entries] of Object.entries(legacyHistory)) if (Array.isArray(entries) && entries.length) searchedIds.add(id);
      const scores = (await storage.get("gamify:scores")) ?? {};
      const cohort = (days) => {
        let total = 0;
        let active = 0;
        for (const [, value] of users) {
          const first = Date.parse(value?.firstSeen ?? value?.registeredAt ?? "") || 0;
          if (!first || now - first > days * day) continue;
          total += 1;
          const last = Date.parse(value?.lastSeen ?? "") || 0;
          if (last && now - last <= day) active += 1;
        }
        return { total, active };
      };
      let faved = 0;
      for (const [, value] of users) if (Array.isArray(value?.favs) && value.favs.length) faved += 1;
      const searched = searchedIds.size;
      // gamify:scores values are objects {points, streak, lastDay, name}, not numbers.
      const quizzed = Object.values(scores).filter((entry) => Number(entry?.points) > 0).length;
      return Response.json({
        total: users.size,
        d1: cohort(1),
        d7: cohort(7),
        d30: cohort(30),
        funnel: { started: users.size, searched, faved, quizzed },
      });
    }
    if (op === "voiceIds") {
      const voiced = await storage.list({ prefix: VOICE_PREFIX });
      return Response.json({ ids: [...voiced.keys()].map((key) => Number(key.slice(VOICE_PREFIX.length))).filter(Number.isFinite) });
    }
    if (op === "voiceDeleteIds") {
      const ids = new Set((Array.isArray(body.ids) ? body.ids : []).map(String));
      let removed = 0;
      for (const id of ids) if (await storage.delete(voiceKey(id))) removed += 1;
      return Response.json({ removed });
    }
    if (op === "voiceDeleteAll") {
      const voiced = await storage.list({ prefix: VOICE_PREFIX });
      let removed = 0;
      for (const [key] of voiced) { await storage.delete(key); removed += 1; }
      return Response.json({ removed });
    }
    if (op === "voicePrune") {
      const active = new Set((Array.isArray(body.activeIds) ? body.activeIds : []).map(String));
      const voiced = await storage.list({ prefix: VOICE_PREFIX });
      let removed = 0;
      for (const [key] of voiced) {
        if (!active.has(String(key.slice(VOICE_PREFIX.length)))) {
          await storage.delete(key);
          removed += 1;
        }
      }
      return Response.json({ removed });
    }
    if (op === "voiceFiles") {
      const wanted = Array.isArray(body.ids) ? body.ids.slice(0, 50) : [];
      const entries = await Promise.all(wanted.map(async (wordId) => [wordId, (await storage.get(voiceKey(wordId)))?.fileId ?? null]));
      return Response.json({ files: Object.fromEntries(entries.filter(([, fileId]) => fileId)) });
    }
    if (op === "bccount") return Response.json({ count: (await this.recipients(exclude)).length });
    if (op === "bcstatus") {
      const job = await storage.get("broadcast");
      return Response.json(job ? { running: true, total: job.total, sent: job.sent, failed: job.failed } : { running: false });
    }
    if (op === "voiceNext") {
      const voiced = await storage.list({ prefix: VOICE_PREFIX });
      for (let index = 0; index < records.length; index += 1) {
        const record = records[index];
        if (record.id == null || voiced.has(voiceKey(record.id))) continue;
        return Response.json({
          id: record.id,
          coptic: record.coptic ?? "",
          pronunciation: record.pronunciation ?? "",
          english: record.english ?? "",
          meaning: record.meaning ?? "",
          recorded: voiced.size,
          total: recordIndexById().size,
        });
      }
      return Response.json(null);
    }
    if (op === "voicedrive") {
      // Merge the Drive link into the saved recording, unless it was replaced by a newer one meanwhile.
      const current = await storage.get(voiceKey(id));
      if (current && current.fileId === fileId) await storage.put(voiceKey(id), { ...current, drive });
      return Response.json({ ok: Boolean(current) });
    }
    if (op === "voicepending") {
      const voiced = await storage.list({ prefix: VOICE_PREFIX });
      const pending = [];
      let pendingTotal = 0;
      for (const [key, value] of voiced) {
        if (value?.drive) continue;
        pendingTotal += 1;
        if (pending.length < (limit ?? 0)) {
          pending.push({ id: Number(key.slice(VOICE_PREFIX.length)), fileId: value.fileId, duration: value.duration ?? null });
        }
      }
      return Response.json({ pending, pendingTotal, total: voiced.size, uploaded: voiced.size - pendingTotal });
    }
    if (op === "surveyVote") {
      // One vote per user per survey: put overwrites (re-vote), a null
      // option (retracted vote) deletes.
      const voteKey = `survey:vote:${key}:${userId}`;
      if (value == null) await storage.delete(voteKey);
      else await storage.put(voteKey, value);
      return Response.json({ ok: true });
    }
    if (op === "surveyResults") {
      const votes = await storage.list({ prefix: `survey:vote:${key}:` });
      const counts = [];
      for (const option of votes.values()) {
        if (Number.isInteger(option) && option >= 0) counts[option] = (counts[option] ?? 0) + 1;
      }
      for (let i = 0; i < counts.length; i += 1) counts[i] ??= 0;
      return Response.json({ counts, voters: votes.size });
    }
    if (op === "surveyMessages") {
      const prefix = `survey:msg:${key}:`;
      const sent = await storage.list({ prefix });
      const messages = [...sent].map(([k, messageId]) => ({ userId: k.slice(prefix.length), messageId }));
      return Response.json({ messages });
    }
    if (op === "bcstart") {
      if (await storage.get("broadcast")) return Response.json({ busy: true });
      const queue = await this.recipients(exclude);
      if (!queue.length) return Response.json({ started: false, total: 0 });
      await storage.put("broadcast", {
        queue, total: queue.length, sent: 0, failed: 0, blocked: 0, fromChat, messageId, poll, surveyId: surveyId ?? null, adminChat: fromChat,
      });
      await storage.setAlarm(Date.now() + 100);
      return Response.json({ started: true, total: queue.length });
    }
    if (op === "sync_start") {
      await storage.put("sync:job", { adminChat: fromChat ?? chatId ?? 0, fast: input === "fast", total: 0, rounds: 0, startedAt: new Date().toISOString() });
      await storage.setAlarm(Date.now() + 5000);
      return Response.json({ ok: true });
    }
    if (op === "sync_cancel") {
      await storage.delete("sync:job");
      await storage.delete(USERS_SYNC_CURSOR);
      return Response.json({ ok: true });
    }
    const userKey = `user:${userId}`;
    if (op === "templates_get") return Response.json({ value: (await storage.get(TEMPLATES_KEY)) ?? {} });
    if (op === "template_save") {
      const all = (await storage.get(TEMPLATES_KEY)) ?? {};
      all[String(key).slice(0, 40)] = { chatId: fromChat, messageId, at: new Date().toISOString() };
      await storage.put(TEMPLATES_KEY, all);
      return Response.json({ ok: true, count: Object.keys(all).length });
    }
    if (op === "optout_stats") {
      const optOut = new Set(((await storage.get(OPTOUT_KEY)) ?? []).map(String));
      const users = await storage.list({ prefix: "user:" });
      let total = 0;
      for (const [storedKey, record] of users) {
        if (record?.blocked || optOut.has(storedKey.slice("user:".length))) continue;
        total += 1;
      }
      return Response.json({ total, optOut: optOut.size });
    }
    if (op === "resetuser") {
      const stored = (await storage.get(userKey)) ?? null;
      if (!stored) return Response.json({ ok: false });
      await storage.delete(userKey);
      return Response.json({ ok: true, hadName: Boolean(stored.name) });
    }
    if (op === "purge_inactive") {
      const days = Math.max(1, Number(limit ?? 30));
      const cutoff = Date.now() - days * 86400000;
      const users = await storage.list({ prefix: "user:" });
      let purged = 0;
      for (const [storedKey, record] of users) {
        if (record?.blocked) continue;
        const stamp = record?.registeredAt || record?.firstSeen || "";
        if (stamp && new Date(stamp).getTime() < cutoff) { await storage.delete(storedKey); purged += 1; }
      }
      if (purged) {
        const total = await storage.get("users:total");
        if (typeof total === "number") await storage.put("users:total", Math.max(0, total - purged));
      }
      return Response.json({ purged, days });
    }
    if (op === "listprefix") {
      const page = await storage.list({ prefix: String(key ?? ""), limit: Math.min(100, Number(limit) || 50) });
      return Response.json({ entries: [...page].map(([k, v]) => ({ key: k, value: v })) });
    }
    if (op === "purgeprefix") {
      const page = await storage.list({ prefix: String(key ?? "") });
      for (const k of page.keys()) await storage.delete(k);
      // Wiping users wholesale invalidates the counter; drop it so the
      // next register recomputes it from the list once.
      if (String(key ?? "").startsWith("user:")) await storage.delete("users:total");
      return Response.json({ purged: page.size });
    }
    if (op === "setnav") {
      // One round trip for the menu position: the object reads, patches and
      // writes its own user record, so two quick taps cannot overwrite each
      // other the way a separate get+put from the Worker could.
      const key = `user:${userId}`;
      const user = (await storage.get(key)) ?? {};
      const next = { ...user };
      if (value) next.menuNav = String(value); else delete next.menuNav;
      await storage.put(key, next);
      return Response.json({ ok: true, menuNav: next.menuNav ?? null });
    }
    if (op === "kbstep") {
      // Read-modify-write inside the object so rapid taps never overwrite each other.
      const user = (await storage.get(userKey)) ?? {};
      if (!user.kb) return Response.json({ active: false });
      const word = applyKeyboardAction(user.kb.word, input);
      await storage.put(userKey, { ...user, kb: { ...user.kb, word } });
      return Response.json({ active: true, word, previous: user.kb.word, msgId: user.kb.msgId });
    }
    if (op === "kbset") {
      const user = (await storage.get(userKey)) ?? {};
      const { kb: previous, ...rest } = user;
      await storage.put(userKey, kb ? { ...rest, kb } : rest);
      return Response.json({ ok: true, previous: previous ?? null });
    }
    return new Response("Bad request", { status: 400 });
  }
}

async function storeCall(env, payload) {
  // In-DO direct path (poller): same storage API, no stub.fetch round trip,
  // so no Durable Object request is spent. Every other caller goes through
  // the binding exactly as before.
  if (env.__directStore) return env.__directStore.handle(payload);
  const stub = env.USERS.get(env.USERS.idFromName("users"));
  const response = await stub.fetch("https://user-store/", { method: "POST", body: JSON.stringify(payload) });
  return response.json();
}

// Per-update memo for user records: one Telegram update reads the same
// user 3-4 times (voice prefs, tail read, ...). Entries live at most 5 s
// and the memo is cleared at the start of every handleUpdate, so no update
// ever sees a record from a previous update. saveUser writes through, so
// a record changed mid-update is never stale afterwards. Scoped per store
// binding (tests use a fresh KV per test — a module-level memo would leak
// one test's users into another's). Callers get a copy: some mutate the
// returned record in place before saving it.
const USER_MEMO_TTL_MS = 5000;
const userMemoByStore = new WeakMap();
function userMemoFor(env) {
  if (!env.USERS) return null;
  let memo = userMemoByStore.get(env.USERS);
  if (!memo) { memo = new Map(); userMemoByStore.set(env.USERS, memo); }
  return memo;
}

async function getUser(env, userId) {
  if (!env.USERS) return null;
  const key = String(userId);
  const memo = userMemoFor(env);
  const hit = memo?.get(key);
  if (hit && Date.now() - hit.at < USER_MEMO_TTL_MS) return hit.record === null ? null : { ...hit.record };
  try {
    const value = (await storeCall(env, { op: "get", key: `user:${key}` })).value ?? null;
    memo?.set(key, { record: value, at: Date.now() });
    return value === null ? null : { ...value };
  } catch (error) {
    console.error("User lookup failed", error instanceof Error ? error.message : "unknown error");
    return null;
  }
}

async function saveUser(env, userId, data) {
  if (!env.USERS) return false;
  try {
    await storeCall(env, { op: "put", key: `user:${userId}`, value: data });
    userMemoFor(env)?.set(String(userId), { record: data, at: Date.now() });
    return true;
  } catch (error) {
    console.error("User save failed", error instanceof Error ? error.message : "unknown error");
    return false;
  }
}

function isValidFullName(value) {
  const name = String(value ?? "").replace(/\s+/gu, " ").trim();
  if (name.length < 2 || name.length > 60) return false;
  // Letters and combining marks only (any language), spaces allowed; no digits, no symbols.
  return /^[\p{L}\p{M} ]+$/u.test(name);
}

function userReplyKeyboardMarkup() {
  return { remove_keyboard: true };
}

function userMainKeyboardMarkup() {
  return { keyboard: [["⌨️ الكيبورد القبطي", "📞 تواصل مع الإدارة"], ["🎲 كلمة عشوائية"]], resize_keyboard: true, is_persistent: true };
}

async function sendWelcome(env, chatId, name) {
  const caption = await getWelcomeCaption(env, name);
  let welcomeKb;
  try {
    const hiddenUi = await getHiddenUi(env, storeCall);
    welcomeKb = adminIds(env).includes(String(chatId))
      ? userMainKeyboardMarkup()
      : { ...userMainKeyboardMarkup(), keyboard: stripHiddenReplyKeyboard(userMainKeyboardMarkup().keyboard, hiddenUi) };
  } catch {
    welcomeKb = userMainKeyboardMarkup();
  }
  try {
    const bytes = Uint8Array.from(atob(welcomeImageBase64), (char) => char.charCodeAt(0));
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("caption", caption);
    form.append("parse_mode", "HTML");
    form.append("reply_markup", JSON.stringify(welcomeKb));
    form.append("photo", new Blob([bytes], { type: "image/jpeg" }), "welcome.jpg");
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendPhoto`, { method: "POST", body: form });
    const result = await response.json().catch(() => ({}));
    if (response.ok && result.ok) return;
    console.error("Telegram sendPhoto failed", result.description ?? response.status);
    if (response.status === 403 || result?.error_code === 403) await markUserBlocked(env, chatId, result.description ?? "sendPhoto 403");
  } catch (error) {
    console.error("Welcome photo failed", error instanceof Error ? error.message : "unknown error");
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text: caption, parse_mode: "HTML", reply_markup: welcomeKb });
}

// Organized commands menu (sent as a separate text message because photo captions are limited to 1024 chars).
// For regular users, commands the admin hid with /hidebutton command <name>
// are left out of the general section (admins always see everything).
async function buildCommandsHelpText(env, userId) {
  const admin = isAdmin(env, userId);
  const hidden = admin ? null : await getHiddenUi(env, storeCall);
  const isHidden = (cmd) => hidden?.command?.includes(String(cmd).replace(/^\/+/u, ""));
  const general = [
    ["/start", "/start — بدء الاستخدام وإظهار القائمة"],
    ["/keyboard", "/keyboard — لوحة مفاتيح قبطية"],
    ["/learn", "/learn — تعلم اللغة القبطية من بوت منفصل"],
    ["/learnhere", "/learnhere — تعلم اللغة القبطية هنا"],
    ["/random", "/random — كلمة عشوائية من القاموس"],
    ["/contact", "/contact — تواصل مع إدارة البوت (أو زر «📞 تواصل مع الإدارة»)"],
    ["/links", "/links — روابط القاموس: التطبيق والموقع والبوتات"],
    ["/share", "/share — مشاركة إعلان النسخة الثانية"],
    ["/copticname", "/copticname — اكتب اسمك بالحروف القبطية"],
    ["/donate", "/donate — تبرع لدعم القاموس"],
  ];
  const lines = [
    "📖 <b>القاموس القبطي الناطق — الأوامر</b>",
    "",
    "🔹 <b>عامة</b>",
    ...general.filter(([cmd]) => !isHidden(cmd)).map(([, text]) => text),
    "💡 اكتب أي كلمة مباشرة للبحث: قبطي / عربي / إنجليزي / فرنسي / ألماني.",
  ];
  if (admin) {
    lines.push("", "🔹 <b>للأدمن فقط</b>");
    lines.push("/admin — لوحة تحكم الأدمن");
    lines.push("/menuadmin — محرر القوائم والأزرار | /addmenu — قائمة جديدة | /addvideo — درس فيديو");
    lines.push("/usage — تقرير استخدام البوت اليومي");
    lines.push("/analytics — تحليلات البحث وأكثر الكلمات بحثًا");
    lines.push("/auditlog — سجل تدقيق تعديلات القاموس");
    lines.push("/export — تصدير القاموس كملف JSON");
    lines.push("/backup — نسخة احتياطية من القاموس");
    lines.push("/broadcast — إرسال جماعي للمستخدمين");
    lines.push("/syncdrive — مزامنة الأصوات مع Drive");
    lines.push("/syncusers — مزامنة المستخدمين مع الشيت");
    lines.push("/record — تسجيل نطق كلمة جديدة");
    lines.push("/setdrive &lt;رابط&gt; — ضبط رابط Apps Script");
    lines.push("/setarchive &lt;here|id&gt; — ضبط مجموعة الأرشيف");
    lines.push("/voice_delete &lt;كلمة&gt; — حذف تسجيل صوتي");
    lines.push("/health — فحص صحة البوت | /uptime — مدة التشغيل");
    lines.push("/note — ملاحظة خاصة | /note حذف لمسحها");
    lines.push("/setwod &lt;كلمة&gt; — كلمة اليوم التلقائية (/setwodtest للتجربة)");
    lines.push("/autoreply كلمة = رد — ردود تلقائية (/autoreply للقائمة)");
    lines.push("/searchlimit &lt;عدد&gt; — حد البحث اليومي | /usagealert &lt;عدد&gt; — تنبيه استخدام");
    lines.push("/tplsave &lt;اسم&gt; — حفظ قالب بث | /tplsend &lt;اسم&gt; — إرساله");
    lines.push("/optout — إحصاء خيار الخروج من البث | /purge &lt;أيام&gt; — حذف الخاملين");
    lines.push("/resetuser &lt;id&gt; — تصفير مستخدم | /pin &lt;id&gt; / /pinhere / /unpin — تثبيت");
    lines.push("/reply &lt;id&gt; &lt;نص&gt; — الرد على رسالة /contact | /exportuserscsv — تصدير المستخدمين");
    lines.push("/alias اختصار = كلمة — اختصار بحث فوري | /motd النص — رسالة اليوم | /points &lt;id&gt; &lt;عدد&gt; — منح/خصم نقاط");
    lines.push("/rules — قواعد البوت (كأدمن: /rules نص أو /rules حذف) | /warn &lt;id&gt; — تحذير (3 = حظر 24س) | /tempban &lt;id&gt; &lt;ساعات&gt; — حظر مؤقت");
    lines.push("/wordinfo &lt;كلمة&gt; — كل حقول الكلمة | /searchcount &lt;كلمة&gt; — عدد مرات بحثها");
    lines.push("— Batch 4 —");
    lines.push("/feature &lt;ميزة&gt; on|off — مفاتيح الميزات (audio/keyboard/contact/...)");
    lines.push("/blacklist add|remove &lt;كلمة&gt; — كلمات محظورة | /whitelist on|off/add|remove — القائمة البيضاء");
    lines.push("/msg &lt;id&gt; &lt;نص&gt; — رسالة مباشرة لمستخدم | /topusers — الأكثر نشاطًا");
    lines.push("/integrity — فحص سلامة القاموس | /nopronounce — كلمات بدون نطق | /noaudio — كلمات بدون صوت");
    lines.push("/findempty &lt;حقل&gt; — خلايا فاضية | /livesearch — بحث مباشر | /hourly — توزيع الساعات");
    lines.push("/livemon — المراقبة المباشرة (تشغيل/إيقاف) | /conversations — المحادثات الأخيرة | /userchat &lt;id&gt; — محادثة مستخدم");
    lines.push("/khmi — حالة مراقبة تسجيلات الإشعارات (تنبيه تلقائي عند أي جهاز جديد)");
    lines.push("/adminaudit — سجل إجراءات الأدمن | /exportsearch — تصدير سجل البحث | /resetstats — تصفير الإحصاءات");
    lines.push("/setbanmsg &lt;نص&gt; — رسالة الحظر | /setmaintmsg &lt;نص&gt; — رسالة الصيانة");
    lines.push("/slowmode on|off|&lt;ثواني&gt; — الوضع البطيء | /clearcache — مسح الكاش");
    lines.push("/testbroadcast — إرسال تجريبي | /bcpause | /bcresume | /bccancel — التحكم في البث");
    lines.push("/importusers — استيراد قائمة معرّفات مستخدمين قديمة دفعة واحدة");
    lines.push("/importsheet <رابط> [تبويب] — استيراد المعرّفات من ورقة Google مباشرة");
    lines.push("/recoverusers — استرجاع مستخدمي فترة الصيانة من السجلات ورفعهم للشيت");
    lines.push("/bulkadd — إضافة عدة كلمات للقاموس دفعة واحدة (سطر لكل كلمة)");
    lines.push("/userfind <اسم> — البحث عن مستخدم بالاسم مع زر رد سريع (بدون معرف)");
    lines.push("/blockedusers — قائمة المحظورين مع زر فك الحظر | /configexport — نسخة احتياطية للإعدادات JSON");
    lines.push("/bcspeed <ثواني> — تأخير الإرسال الجماعي بين كل مستخدم (افتراضي 5 ثوانٍ)");
    lines.push("/syncall — مزامنة جميع المستخدمين للشيت (يكمل من حيث توقف) | /syncreset — تصفير المؤشر");
  }
  return lines.join("\n");
}

// Extra admins are kept in a sync cache (refreshed in the background) so the hot
// isAdmin() path stays synchronous. addExtraAdmin/removeExtraAdmin invalidate it.
let extraAdminsSync = [];
let extraAdminsSyncAt = 0;
async function refreshExtraAdmins(env) {
  if (!env.USERS) return;
  const now = Date.now();
  if (now - extraAdminsSyncAt < ADMIN_CACHE_TTL) return;
  extraAdminsSyncAt = now;
  try { extraAdminsSync = ((await storeCall(env, { op: "get", key: "admins:list" })).value ?? []).map(String); } catch { extraAdminsSync = []; }
}
function adminIds(env) {
  // The fixed owner identity plus any DO-stored extra admins.
  return [DEFAULT_ADMIN_IDS, ...extraAdminsSync];
}

function isAdmin(env, userId) {
  return adminIds(env).includes(String(userId));
}

// Who recorded: full (three-part) name when registered, else the Telegram name; plus Telegram id and username.
function recorderInfo(from, user, userId) {
  return {
    name: String(user?.name || displayName(from)).trim(),
    id: String(userId ?? from?.id ?? ""),
    username: from?.username ?? "",
  };
}

function displayName(person) {
  return [person?.first_name, person?.last_name].filter(Boolean).join(" ").trim() || "بدون اسم";
}

async function notifyAdmins(env, text) {
  for (const id of adminIds(env)) {
    await telegram(env, "sendMessage", { chat_id: id, text, parse_mode: "HTML" });
  }
}

async function notifyGroup(env, text) {
  const chatId = await archiveChatId(env);
  if (!chatId) return;
  try {
    await telegram(env, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML" });
  } catch (error) {
    console.error("Group notify failed", error instanceof Error ? error.message : "unknown error");
  }
}

function voicePrompt(item) {
  if (!item) return "✅ اكتمل تسجيل النطق لكل كلمات القاموس.";
  const lines = [
    "🎙️ تسجيل نطق كلمة جديدة",
    `الكلمة: <b>${escapeHtml(item.coptic || "—")}</b>`,
  ];
  if (item.total) lines.push(`المسجّل: ${item.recorded ?? 0} من ${item.total}`);
  if (item.pronunciation) lines.push(`النطق المكتوب: ${escapeHtml(item.pronunciation)}`);
  if (item.english) lines.push(`الإنجليزية: ${escapeHtml(item.english)}`);
  if (item.meaning) lines.push(`المعنى: ${escapeHtml(String(item.meaning).split(/\s*[،,]\s*/u)[0])}`);
  lines.push("أرسل الآن Voice من تيليجرام لهذه الكلمة. لإيقاف الجلسة أرسل /record_stop.");
  return lines.join("\n");
}

async function renderVoiceWordSuggestions(query, env) {
  const clean = String(query ?? "").replace(/[\r\n]+/gu, " ").trim().slice(0, 160);
  const normalized = normalize(clean);
  const kind = await detectScriptKind(env, normalized);
  const candidates = [];
  if (ARABIC_LETTER.test(normalized)) {
    for (const index of await findMatches(clean, env)) candidates.push(index);
  } else {
    for (const item of await prefixWords(env, kind, normalized, 20)) candidates.push(...item.rows);
  }
  const seen = new Set();
  const keyboard = candidates.filter((index) => {
    const id = records[index]?.id;
    if (id == null || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).slice(0, 20).map((index) => [{
    text: String(records[index]?.coptic ?? "—").replaceAll("`", "").trim().slice(0, 48),
    callback_data: `vr|${records[index].id}`,
  }]);
  return {
    text: keyboard.length ? "اختر الكلمة التي تريد تسجيلها:" : "لم أجد كلمة بهذا البحث. جرّب بحثًا آخر:",
    reply_markup: keyboard.length ? { inline_keyboard: keyboard } : undefined,
  };
}

async function beginVoiceChoice(env, chatId, userId, user) {
  await saveUser(env, userId, { ...user, voicePick: true, voiceRec: undefined });
  await telegram(env, "sendMessage", { chat_id: chatId, text: "🔎 أرسل الكلمة التي تريد تسجيلها، وسأعرض لك اقتراحات القاموس." });
}

async function selectVoiceWord(env, chatId, userId, user, id) {
  const record = records[recordIndexById().get(Number(id))];
  if (!record) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "لم أجد هذه الكلمة، أعد البحث من فضلك." });
    return;
  }
  await saveUser(env, userId, { ...user, voicePick: false, voiceRec: { id: record.id, mode: "chosen" } });
  await telegram(env, "sendMessage", { chat_id: chatId, text: voicePrompt({ ...record, recorded: 0, total: 1 }), parse_mode: "HTML" });
}

async function nextVoicePrompt(env, chatId, userId, user) {
  const item = await storeCall(env, { op: "voiceNext" });
  if (!item) {
    await saveUser(env, userId, { ...user, voiceRec: undefined });
    await telegram(env, "sendMessage", { chat_id: chatId, text: voicePrompt(null), parse_mode: "HTML" });
    return;
  }
  await saveUser(env, userId, { ...user, voicePick: false, voiceRec: { id: item.id, mode: "sequential" } });
  await telegram(env, "sendMessage", { chat_id: chatId, text: voicePrompt(item), parse_mode: "HTML" });
}

async function beginVoiceRecording(env, chatId, userId, user) {
  const activeId = user?.voiceRec?.id ?? records[Number(user?.voiceRec?.index)]?.id;
  if (activeId != null) {
    const active = records[recordIndexById().get(activeId)];
    if (active) {
      await telegram(env, "sendMessage", { chat_id: chatId, text: voicePrompt({ ...active, recorded: 0, total: 1 }), parse_mode: "HTML" });
      return;
    }
  }
  await nextVoicePrompt(env, chatId, userId, user ?? {});
}

async function captureVoiceRecording(env, message, userId, user, ctx) {
  if (!message.voice) {
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "أرسل تسجيلًا كـ Voice من تيليجرام، وليس ملف Audio." });
    return;
  }
  // Older sessions stored a row number; map it to the word's permanent id once.
  const id = user.voiceRec?.id ?? records[Number(user.voiceRec?.index)]?.id;
  const record = records[recordIndexById().get(id)];
  if (id == null || !record) {
    await beginVoiceRecording(env, message.chat.id, userId, user);
    return;
  }
  const claim = await storeCall(env, { op: "voiceClaim", userId, id });
  if (!claim.claimed) {
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ تم استلام تسجيل آخر لهذه الجلسة بالفعل؛ لم أربط هذا الصوت بكلمة ثانية." });
    return;
  }
  await storeCall(env, {
    op: "put",
    key: voiceKey(id),
    value: { fileId: message.voice.file_id, duration: message.voice.duration ?? null, savedAt: new Date().toISOString() },
  });
  // The new recording is live immediately: memoize it and drop the
  // "no recording" note for this word.
  rememberVoiceFileId(voiceKey(id), message.voice.file_id);
  voiceNoRecording.delete(voiceKey(id));
  const archive = archiveAndReport(env, message.chat.id, {
    id,
    record,
    fileId: message.voice.file_id,
    duration: message.voice.duration,
    by: recorderInfo(message.from, user, userId),
  });
  await telegram(env, "sendMessage", {
    chat_id: message.chat.id,
    text: `✅ تم حفظ تسجيل <b>${escapeHtml(record.coptic ?? "الكلمة")}</b>.`,
    parse_mode: "HTML",
  });
  if (user.voiceRec?.mode === "chosen") {
    await saveUser(env, userId, { ...user, voiceRec: undefined, voicePick: true });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔎 أرسل كلمة أخرى للبحث عنها وتسجيلها، أو أرسل /record_stop." });
  } else {
    await nextVoicePrompt(env, message.chat.id, userId, user);
  }
  await inBackground(ctx, archive);
  // لا نرسل التسجيل إلى مجموعة أرشيف؛ archiveAndReport يرفعه مباشرةً إلى
  // Apps Script ثم Google Drive وGoogle Sheets.
}

// Optional archive group: every new recording is also posted there, where a second bot
// (bot-to-bot mode) reads it and the scheduled "Archive recordings" workflow stores the file.
async function archiveChatId(env) {
  try {
    const saved = env.USERS ? await cachedDoGet(env, ARCHIVE_CHAT_KEY, perStoreCache(archiveChatCaches, env), null) : null;
    return saved?.chatId ?? null;
  } catch {
    return null;
  }
}

async function postToArchiveGroup(env, record, fileId, duration) {
  const chatId = await archiveChatId(env);
  if (!chatId || !fileId) return;
  try {
    const parts = splitMeaning(record.meaning ?? "");
    const meaning = parts.join("، ");
    const lines = [
      record.coptic ? `الكلمة: ${record.coptic}` : null,
      meaning ? `المعنى: ${meaning}` : null,
      record.kind ? `النوع: ${record.kind}` : null,
      record.origin ? `الأصل: ${record.origin}` : null,
    ].filter(Boolean);
    const caption = lines.join("\n").slice(0, 1024);
    await sendVoiceToArchive(env, chatId, {
      voice: fileId,
      ...(duration ? { duration } : {}),
      caption,
    });
  } catch (error) {
    console.error("Archive group post failed", error instanceof Error ? error.message : "unknown error");
  }
}

async function setArchiveChat(env, message, argument) {
  const input = argument.trim();
  const reply = (text) => telegram(env, "sendMessage", { chat_id: message.chat.id, text });
  if (input.toLowerCase() === "here") {
    if (!["group", "supergroup"].includes(message.chat.type)) {
      await reply("نفّذ /setarchive here داخل المجموعة نفسها.");
      return;
    }
    await storeCall(env, { op: "put", key: ARCHIVE_CHAT_KEY, value: { chatId: message.chat.id } });
    invalidateCache(perStoreCache(archiveChatCaches, env));
    await reply(`✅ تم ربط هذه المجموعة (${message.chat.id}) لتحويل التسجيلات إلى @Abram444_bot.`);
    return;
  }
  if (input.toLowerCase() === "off") {
    await storeCall(env, { op: "put", key: ARCHIVE_CHAT_KEY, value: null });
    invalidateCache(perStoreCache(archiveChatCaches, env));
    await reply("تم إيقاف إرسال التسجيلات لمجموعة الأرشيف.");
    return;
  }
  if (!input) {
    const current = await archiveChatId(env);
    await reply(current
      ? `مجموعة الأرشيف الحالية: ${current}\nلإيقافها: /setarchive off`
      : "لربط مجموعة الأرشيف أرسل: /setarchive رقم_المجموعة\n(المجموعة يجب أن يكون البوت عضوًا فيها)");
    return;
  }
  if (!/^-?\d{5,20}$/u.test(input)) {
    await reply("رقم المجموعة غير صحيح. أرسل: /setarchive -100xxxxxxxxxx");
    return;
  }
  const test = await telegram(env, "sendMessage", { chat_id: Number(input), text: "✅ تم ربط هذه المجموعة بأرشيف التسجيلات." }).catch(() => null);
  if (!test?.ok) {
    await reply("تعذّر الإرسال لهذه المجموعة. تأكد أن البوت عضو فيها وأن الرقم صحيح.");
    return;
  }
  await storeCall(env, { op: "put", key: ARCHIVE_CHAT_KEY, value: { chatId: Number(input) } });
  invalidateCache(perStoreCache(archiveChatCaches, env));
  await reply("✅ تم الربط. كل تسجيل جديد سيُرسل أيضًا لهذه المجموعة.");
}

// Notify admins when someone joins or leaves a group the bot is in.
async function notifyGroupMembershipChange(env, message) {
  const members = await telegram(env, "getChatMemberCount", { chat_id: message.chat.id });
  if (message?.new_chat_members?.length) {
    const notices = [];
    for (const member of message.new_chat_members) {
      if (member?.is_bot) continue;
      notices.push(`👥 <b>انضم عضو جديد للمجموعة</b>\n👤 ${escapeHtml(displayNameOrEmpty(member) || "بدون اسم")}${member.username ? ` (@${escapeHtml(member.username)})` : ""}\n🆔 <code>${escapeHtml(String(member.id))}</code>${members?.result != null ? `\n👥 أعضاء المجموعة الآن: ${members.result}` : ""}`);
    }
    if (notices.length) await notifyAdmins(env, notices.join("\n\n"));
    return;
  }
  const left = message?.left_chat_member;
  if (left && !left.is_bot) {
    await notifyAdmins(env, `👥 <b>غادر عضو المجموعة</b>\n👤 ${escapeHtml(displayNameOrEmpty(left) || "بدون اسم")}\n🆔 <code>${escapeHtml(String(left.id))}</code>${members?.result != null ? `\n👥 أعضاء المجموعة الآن: ${members.result}` : ""}`);
    return;
  }
}

async function beginBroadcastFromTemplate(env, chatId, userId, user, name, message) {
  const templates = await broadcastTemplates(env);
  const existing = templates[name];
  if (existing?.messageId) {
    await telegram(env, "sendMessage", {
      chat_id: chatId,
      text: `🧷 القالب «${escapeHtml(name)}» محفوظ مسبقًا. أرسل الرسالة الجديدة التي تريد حفظها مكانه، أو اضغط للإرسال الآن:`,
      reply_markup: { inline_keyboard: [[{ text: "🚀 إرسال القالب الآن", callback_data: `tpl|go|${name}` }, { text: "❌ إلغاء", callback_data: "tpl|no" }]] },
    });
  }
  await saveUser(env, userId, { ...user, bc: "await" });
  await setAdminFlow(env, userId, { kind: "tpl_name", name, chatId });
  if (!existing?.messageId) await telegram(env, "sendMessage", { chat_id: chatId, text: "📢 أرسل الآن رسالة القالب (نص، صورة، فيديو، Voice، استبيان…)." });
}

async function beginOptOutStats(env, chatId) {
  const result = await storeCall(env, { op: "optout_stats" });
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: `📢 الإرسال الجماعي يستهدف حاليًا: <b>${Number(result?.total ?? 0).toLocaleString("en-US")}</b> مستخدم\n🔕 مستخدمون مُستثنون (خروج اختياري): <b>${Number(result?.optOut ?? 0).toLocaleString("en-US")}</b>\n\nالمستخدم يخرج بالأمر /stopbroadcast ويعود بـ /startbroadcast.`,
    parse_mode: "HTML",
  });
}

async function sendUptime(env, chatId) {
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: `⏱ مدة تشغيل هذه النسخة من البوت: <b>${formatUptime(Date.now() - BOT_STARTED_AT)}</b>\n📚 سجلات القاموس: ${records.length.toLocaleString("en-US")}\n🕒 وقت الفحص: ${new Date().toISOString()}`,
    parse_mode: "HTML",
  });
}

// The failed call then reports the new id: store it and retry once so the link keeps working.
async function sendVoiceToArchive(env, chatId, payload) {
  let result = await telegram(env, "sendVoice", { ...payload, chat_id: chatId });
  const migratedTo = result?.parameters?.migrate_to_chat_id;
  if (!result?.ok && migratedTo) {
    await storeCall(env, { op: "put", key: ARCHIVE_CHAT_KEY, value: { chatId: migratedTo } });
    invalidateCache(perStoreCache(archiveChatCaches, env));
    result = await telegram(env, "sendVoice", { ...payload, chat_id: migratedTo });
  }
  return result;
}

async function forwardIncomingVoice(env, message) {
  const targetChatId = await archiveChatId(env);
  const source = message.voice ?? message.audio;
  if (!targetChatId) return { ok: false, reason: "not_configured" };
  if (!source || Number(message.chat.id) === Number(targetChatId)) return { ok: false, reason: "same_chat" };
  const duration = source.duration ?? null;
  const kind = message.voice ? "Voice" : "Audio";
  const caption = `@Abram444_bot\n${kind} من المستخدم ${message.from?.first_name ?? ""}`.trim();
  const result = await sendVoiceToArchive(env, targetChatId, {
    voice: source.file_id,
    ...(duration ? { duration } : {}),
    caption,
  });
  if (!result?.ok) {
    console.error("Forward voice to second bot failed", result?.description ?? "unknown error");
    return { ok: false, reason: result?.description ?? "telegram_error" };
  }
  return { ok: true };
}

// Admin: delete the saved recording of a word so it is read by the generated voice again.
async function askDeleteVoice(env, chatId, query) {
  const clean = String(query ?? "").trim();
  if (!clean) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "🗑️ لحذف تسجيلك لكلمة وإرجاعها للصوت الآلي أرسل:\n/voice_delete الكلمة" });
    return;
  }
  const record = await findRecordByQuery(clean, env);
  if (record?.id == null) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "لم أجد هذه الكلمة. أرسلها كما هي في القاموس." });
    return;
  }
  const saved = env.USERS ? (await storeCall(env, { op: "get", key: voiceKey(record.id) })).value : null;
  if (!saved?.fileId) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: `لا يوجد تسجيل محفوظ لكلمة «${record.coptic}»، فهي تُقرأ بالصوت الآلي بالفعل.` });
    return;
  }
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: `🗑️ حذف تسجيل كلمة «${record.coptic}» من البوت وDrive وورقة upload؟\nستعود الكلمة للصوت الآلي.`,
    reply_markup: { inline_keyboard: [[
      { text: "✅ احذف", callback_data: `vd|${record.id}` },
      { text: "↩️ إلغاء", callback_data: "vd|x" },
    ]] },
  });
}

async function askDeleteManyVoices(env, chatId, userId, user, argument, all = false) {
  let ids = [];
  if (all) {
    const page = await storeCall(env, { op: "voiceIds" });
    ids = page.ids ?? [];
  } else {
    const selected = await Promise.all(String(argument ?? "").split(/[|،,\n]+/u).map((item) => findRecordByQuery(item.trim(), env)));
    ids = selected.map((record) => record?.id).filter((id) => id != null);
  }
  ids = [...new Set(ids.map(Number))].slice(0, 100);
  if (!ids.length && !all) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "لم أجد كلمات مسجلة. افصل الكلمات بعلامة | أو فاصلة." });
    return;
  }
  await saveUser(env, userId, { ...user, voiceDeleteBatch: all ? undefined : ids, voiceDeleteAll: all });
  await telegram(env, "sendMessage", { chat_id: chatId, text: all ? `🗑️ سيتم تفريغ مجلد الأصوات وحذف كل صفوف upload (${ids.length} تسجيلًا) من البوت وDrive وSheet في عملية واحدة. هل أؤكد؟` : `🗑️ سيتم حذف ${ids.length} تسجيلات من البوت وDrive وورقة upload. هل أؤكد؟`, reply_markup: { inline_keyboard: [[{ text: "✅ تأكيد الحذف", callback_data: "vdb|yes" }, { text: "↩️ إلغاء", callback_data: "vdb|no" }]] } });
}
async function finishDeleteBatch(env, callback, confirm) {
  const chatId = callback.message?.chat?.id;
  if (!chatId || !isAdmin(env, callback.from?.id)) return;
  const userId = callback.from.id;
  const user = (await getUser(env, userId)) ?? {};
  const edit = (text) => telegram(env, "editMessageText", { chat_id: chatId, message_id: callback.message.message_id, text });
  if (confirm !== "yes") { await saveUser(env, userId, { ...user, voiceDeleteBatch: undefined, voiceDeleteAll: undefined }); await edit("تم إلغاء الحذف."); return; }
  const deleteAll = user.voiceDeleteAll === true;
  const ids = Array.isArray(user.voiceDeleteBatch) ? user.voiceDeleteBatch : [];
  const remote = deleteAll
    ? await deleteRemoteVoices(env, { action: "delete_all" })
    : await deleteRemoteVoices(env, { action: "delete_many", ids });
  if (!remote.ok) { await edit(`❌ تعذّر الحذف الجماعي من Drive/Sheet: ${remote.error ?? "unknown error"}`); return; }
  const local = await storeCall(env, { op: deleteAll ? "voiceDeleteAll" : "voiceDeleteIds", ids });
  await saveUser(env, userId, { ...user, voiceDeleteBatch: undefined, voiceDeleteAll: undefined });
  await edit(deleteAll
    ? `✅ تم تفريغ مجلد الأصوات وحذف ${local.removed ?? remote.deleted ?? 0} تسجيلًا من البوت وDrive وSheet. عاد الصوت الآلي.`
    : `✅ حُذف ${local.removed ?? remote.deleted ?? ids.length} تسجيل من كل الأنظمة، وعاد الصوت الآلي.`);
}
async function finishDeleteVoice(env, callback, choice) {
  const chatId = callback.message?.chat?.id;
  const messageId = callback.message?.message_id;
  if (!chatId || !isAdmin(env, callback.from?.id)) return;
  const edit = (text) => telegram(env, "editMessageText", { chat_id: chatId, message_id: messageId, text });
  if (choice === "x") {
    await edit("تم الإلغاء، التسجيل كما هو.");
    return;
  }
  const record = records.find((item) => String(item.id) === choice);
  if (!record || !env.USERS) {
    await edit("تعذّر الحذف: لم أجد الكلمة.");
    return;
  }
  const remote = await deleteRemoteVoice(env, record.id);
  if (!remote.ok) { await edit(`❌ تعذّر حذف تسجيل «${record.coptic}» من Drive/Sheet: ${remote.error ?? "unknown error"}`); return; }
  await storeCall(env, { op: "delete", key: voiceKey(record.id) });
  voiceFileIdCache.delete(voiceKey(record.id));
  voiceNoRecording.delete(voiceKey(record.id));
  await edit(`✅ حُذف تسجيل «${record.coptic}» من البوت وDrive وورقة upload. ستُقرأ الآن بالصوت الآلي.`);
}

async function stopVoiceRecording(env, chatId, userId, user) {
  await saveUser(env, userId, { ...user, voiceRec: undefined, voicePick: undefined });
  await telegram(env, "sendMessage", { chat_id: chatId, text: "⏸️ تم إيقاف جلسة التسجيل. أرسل /record لاستكمالها من أول كلمة غير مسجلة." });
}

// ---- User directory in the spreadsheet ("User" tab, written by the Apps Script) ----
const USERS_SYNC_CURSOR = "users-sync-cursor";
const USERS_SYNC_BATCH = 200;

function userSheetRow(id, record, from = {}) {
  const tgName = record?.tgName || displayNameOrEmpty(from);
  return {
    id: String(id),
    name: record?.name || tgName || "",
    username: record?.username || from?.username || "",
    joined_at: record?.firstSeen ?? "",
    registered_at: record?.registeredAt ?? "",
    blocked: record?.blocked === true,
    blocked_at: record?.blockedAt ?? "",
  };
}

function displayNameOrEmpty(person) {
  return [person?.first_name, person?.last_name].filter(Boolean).join(" ").trim();
}

const USER_PUSH_CHUNK = 120;
// Rows are written to the sheet in chunks and retried with exponential backoff: one huge POST used to
// abort silently in the middle of a sync, which is why many users never reached the sheet.
async function pushUsers(env, rows) {
  const config = await driveConfig(env);
  if (!config || !rows.length) return { ok: false, skipped: true };
  let lastError = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      for (let i = 0; i < rows.length; i += USER_PUSH_CHUNK) {
        await callAppsScript(config, { action: "users", users: rows.slice(i, i + USER_PUSH_CHUNK) });
      }
      return { ok: true };
    } catch (error) {
      lastError = error instanceof Error ? error.message : "unknown error";
      console.error("User sheet sync failed", lastError);
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
  return { ok: false, error: lastError };
}

async function markUserBlocked(env, chatId, reason = "Telegram 403") {
  if (!env.USERS || chatId == null || !/^\d+$/u.test(String(chatId)) || Number(chatId) <= 0) return;
  const userId = String(chatId);
  const current = await getUser(env, userId);
  if (current?.blocked === true) return;
  const blockedAt = new Date().toISOString();
  const updated = {
    ...(current ?? {}),
    blocked: true,
    blockedAt,
    blockedReason: String(reason).replace(/\s+/gu, " ").slice(0, 180),
  };
  await saveUser(env, userId, updated);
  await pushUsers(env, [userSheetRow(userId, updated)]);
  await notifyAdmins(env, `🚫 <b>مستخدم حظر البوت</b>\n🆔 <code>${escapeHtml(userId)}</code>\n🕒 ${escapeHtml(blockedAt)}\n📌 ${escapeHtml(updated.blockedReason)}`);
}

const USER_SYNC_MAX_PAGES = 6;
// Syncs page after page in a single run instead of stopping after one page, and only advances the cursor
// when the sheet actually accepted the rows. If more users remain, the alarm job continues automatically.
async function syncUsersBatch(env, chatId, options = {}) {
  const config = await driveConfig(env);
  if (!config) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "لم يتم ربط جوجل درايف بعد. استخدم /setdrive أولًا." });
    return { ok: false, error: "drive not linked" };
  }
  const maxPages = Math.max(1, Number(options.maxPages) || USER_SYNC_MAX_PAGES);
  let total = 0;
  let pages = 0;
  let done = false;
  let error = null;
  for (let page = 0; page < maxPages; page += 1) {
    const cursor = env.USERS ? ((await storeCall(env, { op: "get", key: USERS_SYNC_CURSOR })).value ?? null) : null;
    const result = await storeCall(env, { op: "userpage", cursor, limit: USERS_SYNC_BATCH });
    const list = result?.users ?? [];
    if (!list.length) { done = true; break; }
    // Limited parallelism (10 at a time) to avoid Telegram 429 rate-limit on getChat.
    const rows = [];
    for (let c = 0; c < list.length; c += 10) {
      const chunk = list.slice(c, c + 10);
      const chunkRows = await Promise.all(chunk.map(async (item) => {
        let record = item.record ?? {};
        if (!record.tgName && !record.username) {
          const chat = await telegram(env, "getChat", { chat_id: item.id }).catch(() => null);
          if (chat?.ok && chat.result) {
            record = { ...record, tgName: displayNameOrEmpty(chat.result), username: chat.result.username ?? "" };
            await saveUser(env, item.id, record).catch(() => null);
          }
        }
        return userSheetRow(item.id, record);
      }));
      rows.push(...chunkRows);
    }
    const outcome = await pushUsers(env, rows);
    if (!outcome.ok) { error = outcome.error ?? "تعذّر الدفع إلى الشيت"; break; }
    total += rows.length;
    pages += 1;
    await storeCall(env, { op: "put", key: USERS_SYNC_CURSOR, value: result.next ?? null }).catch(() => null);
    if (!result.next) { done = true; break; }
  }
  await storeCall(env, {
    op: "put",
    key: "user-sync:state",
    value: { lastRunAt: new Date().toISOString(), lastRunTotal: total, pages, lastError: error ?? "" },
  }).catch(() => null);
  if (error) {
    await telegram(env, "sendMessage", {
      chat_id: chatId,
      text: `⚠️ توقفت المزامنة بعد ${total} مستخدم: ${error}\nالمؤشر محفوظ، فأعد المحاولة بـ /syncusers — لن يُعاد إرسال من نجح.`,
    });
    return { ok: false, error, total };
  }
  if (done) {
    await storeCall(env, { op: "put", key: USERS_SYNC_CURSOR, value: null }).catch(() => null);
    await telegram(env, "sendMessage", { chat_id: chatId, text: `✅ اكتملت المزامنة: ${total} مستخدم في ${pages} دفعة. تحقّق من تبويب "users".` });
    return { ok: true, total, done: true };
  }
  // More users are still waiting: hand the rest to the alarm job so the admin does not press anything else.
  if (env.USERS) await storeCall(env, { op: "sync_start", fromChat: chatId, input: "fast" }).catch(() => null);
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: `⏳ تمت مزامنة ${total} مستخدم في ${pages} دفعة. الباقي يُكمل تلقائيًا كل 25 ثانية (/synccancel للإيقاف، /syncstatus للمتابعة).`,
  });
  return { ok: true, total, done: false };
}

// Fully registered users are remembered briefly in this isolate (registration never goes backwards),
// so their searches do not wait for a user-store round trip.
const registeredCache = new Map();
const REGISTERED_CACHE_MS = 60000;
// Keeps the per-user in-memory copy in step with a write we just made ourselves,
// so the next message in this isolate reads it from memory instead of the DO.
function patchRegisteredCache(userId, patch) {
  const entry = registeredCache.get(userId);
  if (!entry?.user) return;
  registeredCache.set(userId, { at: entry.at, user: { ...entry.user, ...patch } });
}

// Brand-new users in this update (see registerOnFirstContact): userId ->
// timestamp of the DO's atomic creation. Consumed (deleted) once the
// welcome voice + how-to video are sent; kept on a voice-send failure so
// the next message retries. Pre-existing users never have an entry here.
const brandNewUsers = new Map();

async function registerOnFirstContact(env, message, userId, ctx) {
  if (isAdmin(env, userId) || (message.chat.type ?? "private") !== "private" || !env.USERS) return undefined;
  const from = message.from ?? {};
  const cached = registeredCache.get(userId);
  if (cached && Date.now() - cached.at < REGISTERED_CACHE_MS) return cached.user;
  let result;
  try {
    result = await storeCall(env, { op: "register", userId, profile: { username: from.username ?? "", tgName: displayNameOrEmpty(from) } });
  } catch (error) {
    console.error("Register failed", error instanceof Error ? error.message : "unknown error");
    return undefined;
  }
  // Brand-new user: the DO atomically created the record (created:true
  // exactly once), so this is the user's very first message — remember it
  // here so handleUpdate can send the welcome how-to voice + video before
  // the normal flow. A pre-existing user (any record) never gets an entry
  // and never gets the voice or the video.
  if (result?.created) {
    if (brandNewUsers.size > 5000) brandNewUsers.clear();
    brandNewUsers.set(String(userId), Date.now());
  }
  if (result?.created || result?.changed) {
    await inBackground(ctx, pushUsers(env, [userSheetRow(userId, result.user, from)]));
  }
  if (!result?.created) {
    if (result?.user?.name && !result.user.awaitingName) {
      if (registeredCache.size > 5000) registeredCache.clear();
      registeredCache.set(userId, { at: Date.now(), user: result.user });
    }
    return result?.user;
  }
  const joinNotice = [
    "🆕 <b>انضم مستخدم جديد إلى البوت</b>",
    `👤 الاسم: ${escapeHtml(displayName(from))}`,
    `🔗 المعرّف: ${from.username ? `@${escapeHtml(from.username)}` : "—"}`,
    `🆔 الرقم: <code>${escapeHtml(userId)}</code>`,
    `👥 إجمالي المستخدمين: ${Number(result.total ?? 0).toLocaleString("en-US")}`,
  ].join("\n");
  // Auto-sync the newly registered user to the Google Sheet immediately.
  inBackground(ctx, pushUsers(env, [userSheetRow(userId, result.user)]).catch((e) => console.error("Auto-push user failed", e instanceof Error ? e.message : "unknown")));
  await notifyAdmins(env, joinNotice);
  return result.user;
}

// The welcome voice's Telegram file_id, memoized in isolate memory only
// (like voiceFileIdCache): the first new user after a deploy sends the R2
// URL and Telegram fetches it; later new users reuse the file_id. No DO
// traffic — a new user's first message stays inside its DO budget.
let welcomeVoiceFileId = null;
export function resetWelcomeVoiceCache() { welcomeVoiceFileId = null; }

// Sends the welcome how-to voice note as a Telegram voice message (OGG
// Opus, like the word voice, but the audio comes from the public R2 URL
// instead of an upload — same pattern as the share poster photo). Never
// throws: a failed send is logged and the caller keeps the brand-new flag
// so the next message retries.
async function sendWelcomeVoice(env, chatId) {
  try {
    if (welcomeVoiceFileId) {
      const cached = await telegram(env, "sendVoice", { chat_id: chatId, voice: welcomeVoiceFileId });
      if (cached?.ok) return { ok: true };
      welcomeVoiceFileId = null;
    }
    const result = await telegram(env, "sendVoice", { chat_id: chatId, voice: WELCOME_VOICE_URL });
    if (result?.ok) {
      const fileId = result.result?.voice?.file_id;
      if (fileId) welcomeVoiceFileId = fileId;
      return { ok: true };
    }
    console.error("Welcome voice failed", result?.description ?? "unknown error");
    return { ok: false, reason: result?.description ?? "unknown error" };
  } catch (error) {
    console.error("Welcome voice failed", error instanceof Error ? error.message : "unknown error");
    return { ok: false, reason: "threw" };
  }
}

// The how-to video's Telegram file_id, memoized in isolate memory only
// (same pattern as the welcome voice): the first new user after a deploy
// sends the R2 URL and Telegram fetches it; later new users reuse the
// file_id. No DO traffic.
let howtoVideoFileId = null;
export function resetHowtoVideoCache() { howtoVideoFileId = null; }

// Sends the approved how-to video as a Telegram video message (MP4 from
// the public R2 URL — same pattern as the welcome voice and the lesson
// videos). Never throws: a failed send is logged and the caller still
// continues to the name prompt, so a new user is never left stranded.
async function sendHowtoVideo(env, chatId) {
  try {
    if (howtoVideoFileId) {
      const cached = await telegram(env, "sendVideo", { chat_id: chatId, video: howtoVideoFileId });
      if (cached?.ok) return { ok: true };
      howtoVideoFileId = null;
    }
    const result = await telegram(env, "sendVideo", { chat_id: chatId, video: HOWTO_VIDEO_URL });
    if (result?.ok) {
      const fileId = result.result?.video?.file_id;
      if (fileId) howtoVideoFileId = fileId;
      return { ok: true };
    }
    console.error("How-to video failed", result?.description ?? "unknown error");
    return { ok: false, reason: result?.description ?? "unknown error" };
  } catch (error) {
    console.error("How-to video failed", error instanceof Error ? error.message : "unknown error");
    return { ok: false, reason: "threw" };
  }
}

// Sends the welcome voice + how-to video to a brand-new user, once,
// BEFORE the normal flow (name prompt / /start welcome / FAQ / search):
// voice first, then video, then the caller continues to the name prompt.
// Returns the updated user record when the voice was sent, so the caller
// keeps the welcomeVoiceSent flag in its snapshot (later saveUser calls
// in this update spread that snapshot); null when nothing was sent. The
// flag is written only after a successful voice send; a failed voice send
// keeps the brand-new entry so the next message retries. A failed video
// send is only logged — the flag is still written and the name prompt
// still follows, so the user is never stranded without a next step.
async function maybeSendWelcomeVoice(env, chatId, userId, knownUser) {
  if (!env.USERS || !brandNewUsers.has(String(userId))) return null;
  const user = knownUser ?? (await getUser(env, userId));
  if (!user || user.welcomeVoiceSent) { brandNewUsers.delete(String(userId)); return null; }
  const sent = await sendWelcomeVoice(env, chatId);
  if (!sent.ok) return null; // entry kept: retry on the next message
  await sendHowtoVideo(env, chatId); // best-effort: failure only logs
  brandNewUsers.delete(String(userId));
  const marked = { ...user, welcomeVoiceSent: true };
  await saveUser(env, userId, marked);
  return marked;
}

const BROADCAST_CONFIRM_MARKUP = {
  inline_keyboard: [[
    { text: "✅ تأكيد الإرسال", callback_data: "bc|go" },
    { text: "❌ إلغاء", callback_data: "bc|no" },
  ]],
};

// ---- Scheduled broadcasts: time parsing (Cairo local time) ----
// Accepted forms (Arabic-Indic digits work like Western ones):
//   relative: "بعد ساعتين" / "بعد 30 دقيقة" / "بعد 3 أيام" / "بعد أسبوع"
//   absolute: "بكرة 08:00" / "النهاردة 20:00" / "26/11 08:00" / "26/11/2026 08:00"
// Returns { ok: true, ms } or { ok: false, error } with an Arabic message.
const SCHEDULE_MIN_AHEAD_MS = 60 * 1000;
const SCHEDULE_MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
const ARABIC_DIGITS = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9", "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9" };
function normalizeScheduleDigits(text) {
  return String(text ?? "").replace(/[٠-٩۰-۹]/gu, (d) => ARABIC_DIGITS[d] ?? d);
}
const CAIRO_TZ = "Africa/Cairo";
function cairoOffsetMs(atMs) {
  const dtf = new Intl.DateTimeFormat("en-US", { timeZone: CAIRO_TZ, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const parts = Object.fromEntries(dtf.formatToParts(new Date(atMs)).map((p) => [p.type, p.value]));
  const wallAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour) % 24, Number(parts.minute), Number(parts.second));
  return wallAsUtc - atMs;
}
function cairoWallToMs(year, month, day, hour, minute) {
  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  const first = cairoOffsetMs(wallAsUtc);
  let ms = wallAsUtc - first;
  const second = cairoOffsetMs(ms);
  if (second !== first) ms = wallAsUtc - second;
  return ms;
}
export function formatCairoDateTime(ms) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: CAIRO_TZ, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms)).replace(",", "");
}
function cairoTodayParts(nowMs) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: CAIRO_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(nowMs)).map((p) => [p.type, Number(p.value)]));
  return { year: parts.year, month: parts.month, day: parts.day };
}
export function parseScheduleTime(input, nowMs = Date.now()) {
  const raw = normalizeScheduleDigits(input).trim().replace(/\s+/gu, " ");
  const fail = () => ({ ok: false, error: "❌ لم أفهم الميعاد. جرّب: «بعد ساعتين» أو «بعد 30 دقيقة» أو «بكرة 08:00» أو «26/11 08:00»." });
  if (!raw) return fail();
  const relative = raw.match(/^بعد\s+(.+)$/u);
  if (relative) {
    const rest = relative[1].trim();
    const units = [
      [/^(?:(\d+)\s*)?(?:دقيقة|دقائق|دقيقه)$/u, 60 * 1000, "minute"],
      [/^(?:(\d+)\s*)?(?:ساعة|ساعات|ساعه)$/u, 60 * 60 * 1000, "hour"],
      [/^(?:(\d+)\s*)?(?:يوم|أيام|ايام)$/u, 24 * 60 * 60 * 1000, "day"],
      [/^(?:(\d+)\s*)?(?:أسبوع|أسابيع|اسبوع)$/u, 7 * 24 * 60 * 60 * 1000, "week"],
    ];
    const duals = { "دقيقتين": 2, "ساعتين": 2, "يومين": 2, "أسبوعين": 2 };
    for (const [pattern, unitMs] of units) {
      const m = rest.match(pattern);
      if (m) {
        const n = m[1] ? Number(m[1]) : 1;
        if (!Number.isFinite(n) || n < 1 || n > 366) return fail();
        return finishScheduleTime(nowMs + n * unitMs, nowMs);
      }
    }
    if (Object.hasOwn(duals, rest)) return finishScheduleTime(nowMs + duals[rest] * (rest === "دقيقتين" ? 60 * 1000 : rest === "ساعتين" ? 60 * 60 * 1000 : rest === "يومين" ? 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000), nowMs);
    return fail();
  }
  const timeOnly = raw.match(/^(?:بكرة|بكرا|غداً|غدا|النهاردة|النهارده|اليوم)\s+(\d{1,2}):(\d{2})$/u);
  if (timeOnly) {
    const word = raw.split(/\s+/u)[0];
    const hour = Number(timeOnly[1]);
    const minute = Number(timeOnly[2]);
    if (hour > 23 || minute > 59) return fail();
    const today = cairoTodayParts(nowMs);
    const addDays = /^(?:بكرة|بكرا|غداً|غدا)$/u.test(word) ? 1 : 0;
    const base = new Date(Date.UTC(today.year, today.month - 1, today.day + addDays));
    return finishScheduleTime(cairoWallToMs(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), hour, minute), nowMs);
  }
  const dated = raw.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?\s+(\d{1,2}):(\d{2})$/u);
  if (dated) {
    const day = Number(dated[1]);
    const month = Number(dated[2]);
    const hour = Number(dated[4]);
    const minute = Number(dated[5]);
    if (day < 1 || day > 31 || month < 1 || month > 12 || hour > 23 || minute > 59) return fail();
    const year = dated[3] ? Number(dated[3]) : cairoTodayParts(nowMs).year;
    return finishScheduleTime(cairoWallToMs(year, month, day, hour, minute), nowMs);
  }
  return fail();
}
function finishScheduleTime(ms, nowMs) {
  if (!Number.isFinite(ms)) return { ok: false, error: "❌ لم أفهم الميعاد." };
  if (ms <= nowMs + SCHEDULE_MIN_AHEAD_MS) return { ok: false, error: "❌ الميعاد لازم يكون في المستقبل (بعد دقيقة على الأقل)." };
  if (ms > nowMs + SCHEDULE_MAX_AHEAD_MS) return { ok: false, error: "❌ الميعاد بعيد أوي — أقصى حاجة سنة من دلوقتي." };
  return { ok: true, ms };
}

async function beginBroadcast(env, chatId, userId, user) {
  const status = await storeCall(env, { op: "bcstatus" });
  if (status.running) {
    await telegram(env, "sendMessage", {
      chat_id: chatId,
      text: `⏳ يوجد إرسال جماعي جارٍ الآن: وصل ${status.sent} من ${status.total}. انتظر اكتماله أولًا.`,
    });
    return;
  }
  await saveUser(env, userId, { ...user, bc: "await" });
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: "📢 أرسل الآن الرسالة التي تريد إرسالها للمستخدمين: نص، صورة، فيديو، Voice، ملف، استبيان، أو أي رسالة يدعم Telegram نسخها.\nلإلغاء العملية أرسل /cancel",
  });
}

function scheduleMessageLabel(message) {
  const caption = String(message.text ?? message.caption ?? "").trim();
  if (caption) return caption.slice(0, 60);
  if (message.photo) return "📷 صورة";
  if (message.video) return "🎬 فيديو";
  if (message.voice) return "🎙 رسالة صوتية";
  if (message.audio) return "🎵 ملف صوتي";
  if (message.document) return "📎 ملف";
  if (message.poll) return "📊 استبيان";
  if (message.sticker) return "🌟 ملصق";
  if (message.animation) return "🎞 صورة متحركة";
  return "رسالة";
}

async function beginSchedule(env, chatId, userId, user) {
  await saveUser(env, userId, { ...user, bc: "schedule-await" });
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: "📅 أرسل الآن الرسالة التي تريد جدولتها: نص، صورة، فيديو، Voice، ملف، استبيان، أو أي رسالة يدعم Telegram نسخها.\nلإلغاء العملية أرسل /cancel",
  });
}

async function captureScheduleMessage(env, message, userId, user) {
  await saveUser(env, userId, {
    ...user,
    bc: { mode: "schedule", messageId: message.message_id, ...(message.poll ? { poll: broadcastPollPayload(message.poll) } : {}), label: scheduleMessageLabel(message) },
  });
  await telegram(env, "sendMessage", {
    chat_id: message.chat.id,
    text: "🕐 تمام، الرسالة محفوظة. اكتب الميعاد دلوقتي:\n• «بعد ساعتين» أو «بعد 30 دقيقة» أو «بعد 3 أيام»\n• «بكرة 08:00» أو «النهاردة 20:00»\n• أو تاريخ وساعة زي «26/11 08:00»\n(بتوقيت القاهرة — /cancel للإلغاء)",
  });
}

async function handleScheduleTime(env, message, userId, user, text) {
  const parsed = parseScheduleTime(text);
  if (!parsed.ok) {
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: parsed.error });
    return;
  }
  const scheduled = ((await storeCall(env, { op: "get", key: SCHEDULED_BROADCAST_KEY })).value ?? []);
  const list = Array.isArray(scheduled) ? scheduled : [];
  const { count } = await storeCall(env, { op: "bccount", exclude: adminIds(env) });
  const id = Math.random().toString(36).slice(2, 8);
  const job = {
    id, sendAt: parsed.ms, fromChat: message.chat.id, messageId: user.bc.messageId,
    poll: user.bc.poll ?? null, adminChat: message.chat.id,
    label: user.bc.label ?? "رسالة", createdAt: Date.now(), createdBy: String(userId),
  };
  await storeCall(env, { op: "put", key: SCHEDULED_BROADCAST_KEY, value: [...list, job] });
  await saveUser(env, userId, { ...user, bc: undefined });
  await telegram(env, "sendMessage", {
    chat_id: message.chat.id,
    text: `✅ تمت جدولة الرسالة لـ ${formatCairoDateTime(parsed.ms)} (بتوقيت القاهرة).\n📝 «${job.label}»\n👥 هتتبعت لـ ${Number(count ?? 0).toLocaleString("en-US")} مستخدم.\n🆔 المعرف: ${id} — للإلغاء: /unschedule ${id}\n⚠️ لا تحذف الرسالة الأصلية من هذه المحادثة قبل ميعاد الإرسال.`,
  });
}

async function sendScheduledList(env, chatId) {
  const scheduled = ((await storeCall(env, { op: "get", key: SCHEDULED_BROADCAST_KEY })).value ?? []);
  const list = (Array.isArray(scheduled) ? scheduled : []).sort((a, b) => a.sendAt - b.sendAt);
  if (!list.length) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "📅 لا توجد رسائل مجدولة.\nلجدولة رسالة جديدة استخدم /schedule." });
    return;
  }
  const lines = list.map((j) => `• ${formatCairoDateTime(j.sendAt)} — «${j.label ?? "رسالة"}» (🆔 ${j.id})`);
  await telegram(env, "sendMessage", { chat_id: chatId, text: `📅 الرسائل المجدولة (${list.length}):\n${lines.join("\n")}\n\nللإلغاء: /unschedule <المعرف>` });
}

async function cancelScheduled(env, chatId, id) {
  const scheduled = ((await storeCall(env, { op: "get", key: SCHEDULED_BROADCAST_KEY })).value ?? []);
  const list = Array.isArray(scheduled) ? scheduled : [];
  const found = list.find((j) => String(j?.id) === String(id));
  if (!found) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ لم أجد رسالة مجدولة بالمعرف «${id}».\n/schedules لعرض القائمة.` });
    return;
  }
  await storeCall(env, { op: "put", key: SCHEDULED_BROADCAST_KEY, value: list.filter((j) => j !== found) });
  await telegram(env, "sendMessage", { chat_id: chatId, text: `✅ تم إلغاء الرسالة المجدولة «${found.label ?? "رسالة"}» (${formatCairoDateTime(found.sendAt)}).` });
}

function broadcastPollPayload(poll) {
  if (!poll || typeof poll.question !== "string" || !Array.isArray(poll.options)) return null;
  const options = poll.options
    .filter((option) => typeof option?.text === "string")
    .map((option) => ({
      text: option.text,
      ...(Array.isArray(option.text_entities) && option.text_entities.length ? { text_entities: option.text_entities } : {}),
    }));
  if (options.length < 2 || options.length > 12) return null;

  const type = poll.type === "quiz" ? "quiz" : "regular";
  const correctOptionIds = Array.isArray(poll.correct_option_ids) ? poll.correct_option_ids : null;
  // Telegram requires the answer key to recreate a quiz. If unavailable, retain the
  // ordinary copyMessage attempt but do not silently turn the quiz into a regular poll.
  if (type === "quiz" && !correctOptionIds?.length) return null;

  const payload = {
    question: poll.question,
    options,
    is_anonymous: Boolean(poll.is_anonymous),
    type,
    allows_multiple_answers: Boolean(poll.allows_multiple_answers),
    ...(poll.allows_revoting !== undefined ? { allows_revoting: Boolean(poll.allows_revoting) } : {}),
    ...(poll.shuffle_options !== undefined ? { shuffle_options: Boolean(poll.shuffle_options) } : {}),
    ...(poll.allow_adding_options !== undefined ? { allow_adding_options: Boolean(poll.allow_adding_options) } : {}),
    ...(poll.hide_results_until_closes !== undefined ? { hide_results_until_closes: Boolean(poll.hide_results_until_closes) } : {}),
    ...(poll.question_entities?.length ? { question_entities: poll.question_entities } : {}),
    ...(type === "quiz" ? { correct_option_ids: correctOptionIds } : {}),
    ...(poll.explanation ? { explanation: poll.explanation } : {}),
    ...(poll.explanation_entities?.length ? { explanation_entities: poll.explanation_entities } : {}),
    ...(poll.description ? { description: poll.description } : {}),
    ...(poll.description_entities?.length ? { description_entities: poll.description_entities } : {}),
    ...(poll.is_closed ? { is_closed: true } : {}),
  };

  if (!poll.is_closed && Number.isInteger(poll.open_period) && poll.open_period >= 5 && poll.open_period <= 2628000) {
    payload.open_period = poll.open_period;
  } else if (!poll.is_closed && Number.isInteger(poll.close_date)) {
    const secondsLeft = poll.close_date - Math.floor(Date.now() / 1000);
    if (secondsLeft >= 5 && secondsLeft <= 2628000) payload.open_period = secondsLeft;
    else if (secondsLeft < 5) payload.is_closed = true;
  }
  return payload;
}

async function captureBroadcast(env, message, userId, user) {
  const { count } = await storeCall(env, { op: "bccount", exclude: adminIds(env) });
  if (!count) {
    await saveUser(env, userId, { ...user, bc: undefined });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "لا يوجد مستخدمون مسجّلون لإرسال الرسالة إليهم بعد." });
    return;
  }
  await saveUser(env, userId, {
    ...user,
    bc: { messageId: message.message_id, ...(message.poll ? { poll: broadcastPollPayload(message.poll) } : {}) },
  });
  await telegram(env, "sendMessage", {
    chat_id: message.chat.id,
    reply_to_message_id: message.message_id,
    text: `سيتم إرسال الرسالة أعلاه إلى ${count.toLocaleString("en-US")} مستخدم.\nهل تريد التأكيد؟`,
    reply_markup: BROADCAST_CONFIRM_MARKUP,
  });
}

async function handleBroadcastCallback(env, callback) {
  const answer = (extra = {}) => telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, ...extra });
  const userId = callback.from?.id;
  const chatId = callback.message?.chat?.id;
  if (!isAdmin(env, userId) || !chatId) return answer();
  const user = (await getUser(env, userId)) ?? {};
  const edit = (text) => telegram(env, "editMessageText", {
    chat_id: chatId,
    message_id: callback.message.message_id,
    text,
  });
  if (callback.data === "bc|no" || !user.bc?.messageId) {
    await saveUser(env, userId, { ...user, bc: undefined });
    await answer();
    await edit("تم إلغاء الإرسال الجماعي.");
    return;
  }
  const started = await storeCall(env, {
    op: "bcstart",
    exclude: [...adminIds(env), ...(await optOutList(env))],
    fromChat: chatId,
    messageId: user.bc.messageId,
    poll: user.bc.poll ?? null,
  });
  await saveUser(env, userId, { ...user, bc: undefined });
  await answer();
  if (started.busy) await edit("⏳ يوجد إرسال جماعي جارٍ بالفعل.");
  else if (!started.started) await edit("لا يوجد مستخدمون لإرسال الرسالة إليهم.");
  else await edit(`🚀 بدأ الإرسال إلى ${started.total.toLocaleString("en-US")} مستخدم. سأرسل لك تقريرًا عند الانتهاء.`);
}


// ---- Surveys / polls (استبيانات, admin, Telegram only, 2026-12-15) ----
// /poll creates a survey, previewed to the admin and confirmed with a
// typed «نعم» (no inline buttons), then sent to every user as a native
// Telegram poll through the existing broadcast job, so each student sees
// live percentages in the poll itself right after voting. The poll is
// NON-anonymous: Telegram only reports poll_answer (with the voter) for
// non-anonymous polls, which is how votes are tallied here. One vote per
// user per survey; re-voting updates it, retracting deletes it.
// Storage: survey:active (current survey), survey:poll:<pollId> ->
// surveyId (each recipient gets a distinct poll), survey:vote:<id>:<uid>
// -> option index, survey:msg:<id>:<uid> -> message_id (for /pollclose).
const SURVEY_ACTIVE_KEY = "survey:active";
const SURVEY_MAX_OPTIONS = 10;

export function parseSurveyInline(arg) {
  const parts = String(arg ?? "").split("|").map((x) => x.trim()).filter(Boolean);
  if (parts.length < 3) return null;
  return { question: parts[0], options: parts.slice(1) };
}
export function validateSurvey(question, options) {
  const q = String(question ?? "").trim();
  const opts = (Array.isArray(options) ? options : []).map((o) => String(o ?? "").trim()).filter(Boolean);
  if (!q) return { ok: false, error: "❌ السؤال فاضي. اكتب سؤال الاستبيان." };
  if (q.length > 300) return { ok: false, error: "❌ السؤال طويل أوي (أقصى حاجة 300 حرف)." };
  if (opts.length < 2) return { ok: false, error: "❌ لازم اختيارين على الأقل، كل اختيار في سطر." };
  if (opts.length > SURVEY_MAX_OPTIONS) return { ok: false, error: `❌ أقصى حاجة ${SURVEY_MAX_OPTIONS} اختيارات.` };
  if (opts.some((o) => o.length > 100)) return { ok: false, error: "❌ كل اختيار أقصاه 100 حرف." };
  return { ok: true, question: q, options: opts };
}
export function surveyResultsText(survey, counts) {
  const total = counts.reduce((a, b) => a + b, 0);
  const lines = survey.options.map((opt, i) => {
    const n = counts[i] ?? 0;
    const pct = total ? Math.round((n / total) * 100) : 0;
    return `${i + 1}. ${opt} — ${n.toLocaleString("en-US")} (${pct}%)`;
  });
  return [
    `📊 نتائج الاستبيان${survey.closed ? " (مقفول)" : ""}`,
    `❓ ${survey.question}`,
    ...lines,
    `👥 إجمالي المصوّتين: ${total.toLocaleString("en-US")}`,
  ].join("\n");
}
async function activeSurvey(env) {
  const v = ((await storeCall(env, { op: "get", key: SURVEY_ACTIVE_KEY })).value) ?? null;
  return v && typeof v === "object" && v.id ? v : null;
}
async function surveyPreview(env, chatId, userId, user, question, options) {
  const exclude = [...adminIds(env), ...(await optOutList(env))];
  const { count } = await storeCall(env, { op: "bccount", exclude });
  await saveUser(env, userId, { ...user, surveyFlow: { step: "confirm", question, options } });
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: [
      "📊 معاينة الاستبيان:",
      `❓ ${question}`,
      ...options.map((o, i) => `${i + 1}. ${o}`),
      "",
      `سيتم إرساله إلى ${Number(count ?? 0).toLocaleString("en-US")} مستخدم كاستبيان تيليجرام، والنسب تظهر للطالب لحظيًا بعد التصويت.`,
      "اكتب «نعم» للإرسال، أو /cancel للإلغاء.",
    ].join("\n"),
  });
}
async function beginSurvey(env, chatId, userId, user, arg) {
  const status = await storeCall(env, { op: "bcstatus" });
  if (status.running) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: `⏳ يوجد إرسال جماعي جارٍ الآن: وصل ${status.sent} من ${status.total}. انتظر اكتماله أولًا.` });
    return;
  }
  const inline = parseSurveyInline(arg);
  if (inline) {
    const v = validateSurvey(inline.question, inline.options);
    if (!v.ok) { await telegram(env, "sendMessage", { chat_id: chatId, text: v.error }); return; }
    await surveyPreview(env, chatId, userId, user, v.question, v.options);
    return;
  }
  await saveUser(env, userId, { ...user, surveyFlow: { step: "question" } });
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: "📊 إنشاء استبيان جديد.\nاكتب سؤال الاستبيان دلوقتي.\n(أو في مرة واحدة: /poll السؤال | اختيار 1 | اختيار 2)\nلإلغاء العملية أرسل /cancel",
  });
}
// Returns true when the admin's text was consumed by the survey flow.
async function handleSurveyFlowText(env, message, userId, user, text) {
  const flow = user?.surveyFlow;
  if (!flow) return false;
  const chatId = message.chat.id;
  if (flow.step === "question") {
    if (!text || text.startsWith("/")) return false;
    const v = validateSurvey(text, ["أ", "ب"]);
    if (!v.ok) { await telegram(env, "sendMessage", { chat_id: chatId, text: v.error }); return true; }
    await saveUser(env, userId, { ...user, surveyFlow: { step: "options", question: v.question } });
    await telegram(env, "sendMessage", { chat_id: chatId, text: `❓ ${v.question}\n\nاكتب الاختيارات دلوقتي، كل اختيار في سطر (من 2 إلى ${SURVEY_MAX_OPTIONS}).\nلإلغاء العملية أرسل /cancel` });
    return true;
  }
  if (flow.step === "options") {
    if (!text || text.startsWith("/")) return false;
    const options = text.split(/\r?\n/u).map((o) => o.replace(/^\s*\d+\s*[.)-]\s*/u, "").trim()).filter(Boolean);
    const v = validateSurvey(flow.question, options);
    if (!v.ok) { await telegram(env, "sendMessage", { chat_id: chatId, text: `${v.error}\nاكتب الاختيارات تاني، كل اختيار في سطر.` }); return true; }
    await surveyPreview(env, chatId, userId, user, v.question, v.options);
    return true;
  }
  if (flow.step === "confirm") {
    if (text === "نعم" || text === "ايوه" || text === "أيوه" || text === "yes") {
      await saveUser(env, userId, { ...user, surveyFlow: undefined });
      await startSurvey(env, chatId, userId, flow.question, flow.options);
      return true;
    }
    if (text === "لا" || text === "لأ" || text === "no") {
      await saveUser(env, userId, { ...user, surveyFlow: undefined });
      await telegram(env, "sendMessage", { chat_id: chatId, text: "تم إلغاء الاستبيان." });
      return true;
    }
    if (!text.startsWith("/")) {
      await telegram(env, "sendMessage", { chat_id: chatId, text: "اكتب «نعم» لإرسال الاستبيان، أو /cancel للإلغاء." });
      return true;
    }
  }
  return false;
}
async function startSurvey(env, chatId, userId, question, options) {
  const survey = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    question, options, closed: false, createdAt: Date.now(), createdBy: String(userId),
  };
  await storeCall(env, { op: "put", key: SURVEY_ACTIVE_KEY, value: survey });
  const started = await storeCall(env, {
    op: "bcstart",
    exclude: [...adminIds(env), ...(await optOutList(env))],
    fromChat: chatId,
    messageId: null,
    surveyId: survey.id,
    poll: {
      question,
      options: options.map((text) => ({ text })),
      is_anonymous: false,
      type: "regular",
      allows_multiple_answers: false,
      allows_revoting: true,
    },
  });
  if (started.busy) {
    await storeCall(env, { op: "put", key: SURVEY_ACTIVE_KEY, value: { ...survey, closed: true } });
    await telegram(env, "sendMessage", { chat_id: chatId, text: "⏳ يوجد إرسال جماعي جارٍ بالفعل، فما اتبعتش الاستبيان. جرّب تاني بعد ما يخلص." });
  } else if (!started.started) {
    await storeCall(env, { op: "put", key: SURVEY_ACTIVE_KEY, value: { ...survey, closed: true } });
    await telegram(env, "sendMessage", { chat_id: chatId, text: "لا يوجد مستخدمون لإرسال الاستبيان إليهم." });
  } else {
    await telegram(env, "sendMessage", {
      chat_id: chatId,
      text: `🚀 بدأ إرسال الاستبيان إلى ${started.total.toLocaleString("en-US")} مستخدم.\n📊 النتائج لحظيًا: /pollresults\n🔒 للقفل: /pollclose`,
    });
  }
}
async function sendSurveyResults(env, chatId) {
  const survey = await activeSurvey(env);
  if (!survey) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "📊 لا يوجد استبيان بعد.\nلإنشاء استبيان: /poll" });
    return;
  }
  const { counts } = await storeCall(env, { op: "surveyResults", key: survey.id });
  await telegram(env, "sendMessage", { chat_id: chatId, text: surveyResultsText(survey, Array.isArray(counts) ? counts : []) });
}
async function closeSurvey(env, chatId, ctx) {
  const survey = await activeSurvey(env);
  if (!survey) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "📊 لا يوجد استبيان لقَفله.\nلإنشاء استبيان: /poll" });
    return;
  }
  if (survey.closed) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "🔒 الاستبيان مقفول أصلًا.\n📊 النتائج: /pollresults" });
    return;
  }
  const closed = { ...survey, closed: true, closedAt: Date.now() };
  await storeCall(env, { op: "put", key: SURVEY_ACTIVE_KEY, value: closed });
  const { counts } = await storeCall(env, { op: "surveyResults", key: survey.id });
  await telegram(env, "sendMessage", { chat_id: chatId, text: `🔒 تم قفل الاستبيان.\n\n${surveyResultsText(closed, Array.isArray(counts) ? counts : [])}` });
  // Stop every recipient's poll so no further votes can be cast. Chunked
  // in the background: a large survey means many stopPoll calls.
  const stopAll = (async () => {
    const { messages } = await storeCall(env, { op: "surveyMessages", key: survey.id });
    const list = Array.isArray(messages) ? messages : [];
    for (let i = 0; i < list.length; i += 20) {
      await Promise.all(list.slice(i, i + 20).map((m) =>
        telegram(env, "stopPoll", { chat_id: m.userId, message_id: m.messageId }).catch(() => null)));
    }
  })();
  await inBackground(ctx, stopAll);
}
// A survey vote arrives as poll_answer. Returns true when it belonged to
// a survey (so the oral quiz never sees it).
async function handleSurveyPollAnswer(env, pollAnswer) {
  const userId = pollAnswer?.user?.id;
  const pollId = pollAnswer?.poll_id;
  if (!userId || !pollId) return false;
  const surveyId = ((await storeCall(env, { op: "get", key: `survey:poll:${pollId}` })).value) ?? null;
  if (!surveyId) return false;
  const survey = await activeSurvey(env);
  if (!survey || survey.id !== surveyId || survey.closed) return true;
  const chosen = Array.isArray(pollAnswer.option_ids) ? pollAnswer.option_ids[0] : undefined;
  const option = Number.isInteger(chosen) && chosen >= 0 && chosen < survey.options.length ? chosen : null;
  await storeCall(env, { op: "surveyVote", key: surveyId, userId, value: option });
  return true;
}

// ---- Daily request counter (compare with the free plan's 100,000 requests/day) ----
const DAILY_REQUEST_LIMIT = 100000;
const USAGE_ALERT_LEVELS = [50000, 80000, 95000, 100000];
const USAGE_FLUSH_EVERY = 20;
const USAGE_FLUSH_MS = 60000;
const usageState = { day: "", pending: 0, flushedAt: 0, byPath: {} };

// Detailed /usage: Worker requests split by endpoint kind (Arabic labels
// used by sendUsageReport). Static app files never reach the fetch handler
// (Cloudflare serves them from the asset system), so they have no kind.
const USAGE_PATH_LABELS = {
  cert: "شهادات من التطبيق",
  exam: "تحقق كود امتحان",
  checkcode: "فحص كود",
  getcode: "الحصول على الرقم الكودي",
  media: "وسائط عبر الووركر",
  health: "فحص الصحة",
  webhook: "ويبهوك",
  api: "API القاموس",
  voice: "رفع صوت",
  export: "تصدير الأصوات",
  import: "استيراد الدروس",
  setup: "إعداد",
  root: "الصفحة الرئيسية",
  other: "أخرى",
};
function usageKindForPath(pathname) {
  const path = String(pathname ?? "");
  if (path === "/cert") return "cert";
  if (path === "/exam-pattern") return "exam";
  if (path === "/checkcode") return "checkcode";
  if (path === "/getcode") return "getcode";
  if (path === "/getcode-verify") return "getcode";
  if (path === "/getcode-registry") return "getcode";
  if (path === "/health") return "health";
  if (path.startsWith("/media/") || path.startsWith("/video/")) return "media";
  if (path === "/webhook") return "webhook";
  if (path === "/api/dictionary") return "api";
  if (path === "/voice-drive") return "voice";
  if (path === "/export-voices" || path.startsWith("/export-voice/")) return "export";
  if (path === "/__learn-import") return "import";
  if (path === "/__setup") return "setup";
  if (path === "/") return "root";
  return "other";
}

// ---- Pro feature: per-user rate limiting (sliding window, in-memory) ----
const RATE_LIMIT_WINDOW_MS = 10000;
const RATE_LIMIT_MAX = 30; // messages per window for regular users
const RATE_LIMIT_ADMIN_MULTIPLIER = 5;
const RATE_WARN_COOLDOWN_MS = 30000;
const rateBuckets = new Map(); // userId -> { windowStart, count }
const rateLastWarn = new Map(); // userId -> last warning timestamp
function checkRateLimit(userId, admin, customMax = null) {
  const now = Date.now();
  const base = Number(customMax) > 0 ? Number(customMax) : RATE_LIMIT_MAX;
  const max = admin ? base * RATE_LIMIT_ADMIN_MULTIPLIER : base;
  const key = String(userId);
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= RATE_LIMIT_WINDOW_MS) {
    bucket = { windowStart: now, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (rateBuckets.size > 20000) {
    const cutoff = now - RATE_LIMIT_WINDOW_MS;
    for (const [k, v] of rateBuckets) if (v.windowStart < cutoff) rateBuckets.delete(k);
  }
  const lastWarn = rateLastWarn.get(key) ?? 0;
  const shouldWarn = bucket.count > max && now - lastWarn > RATE_WARN_COOLDOWN_MS;
  if (shouldWarn) rateLastWarn.set(key, now);
  return { allowed: bucket.count <= max, count: bucket.count, max, shouldWarn };
}

// ---- Pro feature: usage analytics (searches/commands/inline + top searched words) ----
// Kept in memory and snapshotted to the Durable Object periodically so it survives cold starts.
const ANALYTICS_FLUSH_EVERY = 50;
const ANALYTICS_FLUSH_MS = 120000;
const analyticsState = { searches: 0, commands: 0, inline: 0, topWords: new Map(), lastFlush: Date.now(), pending: 0 };
function trackUsage(kind, word) {
  if (kind === "search") {
    analyticsState.searches += 1;
    if (word) {
      const key = normalize(String(word)).slice(0, 80);
      if (key) analyticsState.topWords.set(key, (analyticsState.topWords.get(key) ?? 0) + 1);
    }
  } else if (kind === "command") {
    analyticsState.commands += 1;
  } else if (kind === "inline") {
    analyticsState.inline += 1;
  }
  analyticsState.pending += 1;
}
async function flushAnalyticsSnapshot(env) {
  if (!env.USERS) return;
  const now = Date.now();
  if (analyticsState.pending < ANALYTICS_FLUSH_EVERY && now - analyticsState.lastFlush < ANALYTICS_FLUSH_MS) return;
  const delta = {
    searches: analyticsState.searches,
    commands: analyticsState.commands,
    inline: analyticsState.inline,
    topWords: Object.fromEntries([...analyticsState.topWords.entries()].sort((a, b) => b[1] - a[1]).slice(0, 100)),
  };
  try {
    await storeCall(env, { op: "analyticsAdd", value: delta });
    analyticsState.searches = 0; analyticsState.commands = 0; analyticsState.inline = 0; analyticsState.topWords.clear();
    analyticsState.pending = 0; analyticsState.lastFlush = now;
  } catch (error) {
    // Keep the counters buffered (they are unbounded ints, the top list
    // is capped); back off so a down DO is not retried on every update.
    analyticsState.lastFlush = now;
    console.error("Analytics snapshot failed", error instanceof Error ? error.message : "unknown error");
  }
}
async function readAnalyticsReport(env) {
  const persisted = env.USERS ? ((await storeCall(env, { op: "get", key: "analytics:snapshot" })).value ?? null) : null;
  const top = new Map(persisted?.topWords ?? []);
  for (const [word, count] of analyticsState.topWords) top.set(word, (top.get(word) ?? 0) + count);
  return {
    searches: (persisted?.searches ?? 0) + analyticsState.searches,
    commands: (persisted?.commands ?? 0) + analyticsState.commands,
    inline: (persisted?.inline ?? 0) + analyticsState.inline,
    topWords: [...top.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15),
    updatedAt: persisted?.updatedAt ?? null,
  };
}

// ---- Pro feature: audit log for dictionary edits/appends (ring buffer + DO snapshot) ----
const AUDIT_MAX_MEMORY = 200;
const auditLog = [];
function logAudit(entry) {
  const record = { at: new Date().toISOString(), ...entry };
  auditLog.push(record);
  if (auditLog.length > AUDIT_MAX_MEMORY) auditLog.shift();
  console.log(JSON.stringify({ ev: "audit", ...entry }));
}
async function flushAuditLog(env) {
  if (!env.USERS || !auditLog.length) return;
  const pending = [...auditLog];
  try {
    await storeCall(env, { op: "auditAppend", value: pending });
    auditLog.splice(0, pending.length);
  } catch (error) {
    // Keep the entries buffered; cap the array so a long DO outage
    // cannot grow memory without bound. The next flush retries.
    if (auditLog.length > AUDIT_MAX_MEMORY * 2) auditLog.splice(0, auditLog.length - AUDIT_MAX_MEMORY * 2);
    console.error("Audit log flush failed", error instanceof Error ? error.message : "unknown error");
  }
}
async function readAuditLog(env) {
  const persisted = env.USERS ? ((await storeCall(env, { op: "get", key: "auditlog:recent" })).value ?? []) : [];
  return [...persisted, ...auditLog].slice(-30).reverse();
}

// ---- Pro feature: send a JSON/CSV file as a Telegram document (used by export & backup) ----
async function sendTextFile(env, chatId, filename, text, caption, mime = "application/json") {
  try {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append("caption", String(caption ?? ""));
    form.append("parse_mode", "HTML");
    form.append("document", new Blob([text], { type: mime }), filename);
    const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, { method: "POST", body: form });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) console.error("Telegram sendDocument failed", result.description ?? response.status);
    return result;
  } catch (error) {
    console.error("sendTextFile failed", error instanceof Error ? error.message : "unknown error");
    return { ok: false, error: error instanceof Error ? error.message : "unknown error" };
  }
}

function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

// ============================================================================
// Admin feature suite: cached DO state + helpers (bans, extra admins,
// maintenance mode, editable welcome, error log, search history, suggestions)
// ============================================================================
const ADMIN_CACHE_TTL = 60000;
const extraAdminsCache = { value: null, at: 0 };
const bansCache = { value: null, at: 0 };
const maintCache = { value: null, at: 0 };
const welcomeCache = { value: null, at: 0 };
// Safety gates (lockdown / verifygate / bans / whitelist / maintenance /
// slow-mode) must propagate within seconds, not a minute.
const SAFETY_CACHE_TTL = 15000;
// In-flight DO reads, keyed by cache object: concurrent readers of the
// same setting share one fetch instead of stampeding the DO.
const cacheInflight = new Map();
// Invalidation counter per cache object: a fetch that started before a
// setter invalidated the cache must not write its pre-write value back.
const cacheVersions = new Map();
async function cachedDoGet(env, key, cache, fallback = null, ttl = ADMIN_CACHE_TTL) {
  const now = Date.now();
  // A loaded entry stays fresh until its TTL passes — including null. The
  // old guard returned only non-null values, so null settings were re-read
  // from the DO on every call, and non-null values were served stale forever.
  if (cache.at !== 0 && now - cache.at < ttl) return cache.value;
  const pending = cacheInflight.get(cache);
  if (pending) return pending;
  const job = (async () => {
    const version = cacheVersions.get(cache) ?? 0;
    let value = fallback;
    if (env.USERS) { try { value = (await storeCall(env, { op: "get", key })).value ?? fallback; } catch { value = fallback; } }
    if ((cacheVersions.get(cache) ?? 0) === version) { cache.value = value; cache.at = Date.now(); }
    return value;
  })();
  cacheInflight.set(cache, job);
  try { return await job; } finally { cacheInflight.delete(cache); }
}
function invalidateCache(cache) { cache.value = null; cache.at = 0; cacheVersions.set(cache, (cacheVersions.get(cache) ?? 0) + 1); }
// Lets modules that write settings directly (src/pro-admin2.js) invalidate
// the matching in-memory cache; without this a toggle answers "✅" while
// the old cached value keeps being served (lockdown / verifygate).
function invalidateSettingsCache(key) {
  if (key === "lockdown") invalidateCache(lockdownCache);
  else if (key === "verifygate") invalidateCache(verifyGateCache);
}

// ---- Extra admins (merged with the fixed DEFAULT_ADMIN_IDS) ----
async function extraAdminIds(env) {
  const list = await cachedDoGet(env, "admins:list", extraAdminsCache, []);
  return Array.isArray(list) ? list.map(String) : [];
}
async function addExtraAdmin(env, id) {
  const list = await extraAdminIds(env);
  const sid = String(id);
  if (!list.includes(sid)) list.push(sid);
  if (env.USERS) await storeCall(env, { op: "put", key: "admins:list", value: list });
  invalidateCache(extraAdminsCache); extraAdminsSyncAt = 0;
}
async function removeExtraAdmin(env, id) {
  const list = (await extraAdminIds(env)).filter((x) => x !== String(id));
  if (env.USERS) await storeCall(env, { op: "put", key: "admins:list", value: list });
  invalidateCache(extraAdminsCache); extraAdminsSyncAt = 0;
}

// ---- Bans ----
async function bannedSet(env) {
  const obj = await cachedDoGet(env, "bans:list", bansCache, {}, SAFETY_CACHE_TTL);
  return obj && typeof obj === "object" ? obj : {};
}
async function isBanned(env, userId) {
  const entry = (await bannedSet(env))[String(userId)];
  if (!entry) return false;
  // Temp bans expire on their own: first check after expiry lifts the ban.
  if (entry.until && new Date(entry.until).getTime() < Date.now()) { await unbanUser(env, userId); return false; }
  return true;
}
async function banUser(env, userId, reason = "") {
  const set = await bannedSet(env);
  set[String(userId)] = { at: new Date().toISOString(), reason: String(reason).slice(0, 120) };
  if (env.USERS) await storeCall(env, { op: "put", key: "bans:list", value: set });
  invalidateCache(bansCache);
  const user = (await getUser(env, userId)) ?? {};
  if (env.USERS && user) await saveUser(env, userId, { ...user, blocked: true, bannedAt: new Date().toISOString() });
}
async function unbanUser(env, userId) {
  const set = await bannedSet(env);
  delete set[String(userId)];
  if (env.USERS) await storeCall(env, { op: "put", key: "bans:list", value: set });
  invalidateCache(bansCache);
  const user = (await getUser(env, userId)) ?? {};
  if (env.USERS && user) { const { blocked, blockedReason, bannedAt, ...rest } = user; await saveUser(env, userId, rest); }
}

// ---- Maintenance mode ----
async function maintenanceOn(env) { return Boolean(await cachedDoGet(env, "maintenance:on", maintCache, false, SAFETY_CACHE_TTL)); }
async function setMaintenance(env, on) {
  if (env.USERS) await storeCall(env, { op: "put", key: "maintenance:on", value: Boolean(on) });
  invalidateCache(maintCache);
}

// ---- Live monitor toggle (admin only) ----
const liveMonCache = { value: null, at: 0 };
async function liveMonitorOn(env) { return Boolean(await cachedDoGet(env, "livemon:enabled", liveMonCache, false)); }
async function setLiveMonitor(env, on) {
  if (env.USERS) await storeCall(env, { op: "put", key: "livemon:enabled", value: Boolean(on) });
  invalidateCache(liveMonCache);
}
// Forward one incoming user message to every admin, live, with a
// quick-reply button (plugs into the existing replyto flow).
async function forwardLiveMessage(env, message, userId, name) {
  const label = convLabelFor(message);
  if (!label) return;
  const when = new Date().toLocaleTimeString("en-GB");
  const who = `🔴 <b>${escapeHtml(String(name ?? "بدون اسم"))}</b> (<code>${escapeHtml(String(userId))}</code>) • ${when}`;
  const body = label.text ? `${who}\n${escapeHtml(label.text.slice(0, 1000))}` : `${who}\n${convKindLabel(label.kind)}`;
  for (const adminId of adminIds(env)) {
    await telegram(env, "sendMessage", { chat_id: Number(adminId), text: body, parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "↩️ رد سريع", callback_data: `replyto|${userId}` }]] } }).catch(() => null);
  }
}

// ---- Editable welcome caption ----
const DEFAULT_WELCOME_CAPTION = (name) => `مرحبًا بك ${escapeHtml(name)}، في القاموس القبطي الناطق، تفضل الان بكتابة أي كلمة للبحث عنها.`;
async function getWelcomeCaption(env, name) {
  const custom = await cachedDoGet(env, "welcome:caption", welcomeCache, null);
  if (typeof custom === "string" && custom.trim()) return custom.replaceAll("{name}", escapeHtml(name));
  return DEFAULT_WELCOME_CAPTION(name);
}
async function setWelcomeCaption(env, text) {
  if (env.USERS) await storeCall(env, { op: "put", key: "welcome:caption", value: String(text ?? "").slice(0, 900) });
  invalidateCache(welcomeCache);
}
async function resetWelcomeCaption(env) {
  if (env.USERS) await storeCall(env, { op: "delete", key: "welcome:caption" });
  invalidateCache(welcomeCache);
}


// ---- Unanswered searches: what users looked for and the dictionary does not have ----
const missLog = new Map();
const MISS_LOG_MAX = 400;
function trackMiss(query) {
  const key = String(query ?? "").replace(/\s+/gu, " ").trim().slice(0, 80);
  if (!key || key.length < 2) return;
  missLog.set(key, (missLog.get(key) ?? 0) + 1);
  if (missLog.size > MISS_LOG_MAX) { const first = missLog.keys().next().value; if (first) missLog.delete(first); }
}
async function flushMisses(env) {
  if (!env.USERS || !missLog.size) return;
  try {
    const previous = (await storeCall(env, { op: "get", key: "misses:snapshot" })).value ?? {};
    for (const [word, count] of missLog) previous[word] = (previous[word] ?? 0) + count;
    missLog.clear();
    const top = Object.entries(previous).sort((a, b) => b[1] - a[1]).slice(0, 300);
    await storeCall(env, { op: "put", key: "misses:snapshot", value: Object.fromEntries(top) });
  } catch (error) { console.error("Miss log flush failed", error instanceof Error ? error.message : "unknown error"); }
}
async function readMisses(env) {
  const persisted = env.USERS ? ((await storeCall(env, { op: "get", key: "misses:snapshot" })).value ?? {}) : {};
  const merged = new Map(Object.entries(persisted));
  for (const [word, count] of missLog) merged.set(word, (merged.get(word) ?? 0) + count);
  return [...merged.entries()].sort((a, b) => b[1] - a[1]);
}
async function clearMisses(env) {
  missLog.clear();
  if (env.USERS) await storeCall(env, { op: "put", key: "misses:snapshot", value: {} });
}
// Sizes of the in-isolate caches, used by /cacheinfo.
function cacheInfo() {
  const configCaches = [featureFlagsCache, blacklistCache, whitelistCache, whitelistModeCache, banMsgCache, maintMsgCache,
    slowModeCache, extraAdminsCache, bansCache, maintCache, welcomeCache, rateLimitCache, gamifyCache, apiKeyCache,
    wodCache, autoReplyCache, searchLimitCache, alertsCache, templatesCache, optOutCache, notesCache];
  return [
    ["كاش الإعدادات الممتلئ", configCaches.filter((cache) => cache.value !== null).length],
    ["آخر عمليات البحث (الذاكرة)", recentSearches.length],
    ["سجل الكلمات بلا نتائج", missLog.size],
    ["سجل الأخطاء", errorLog.length],
    ["سجل تدقيق القاموس", auditLog.length],
    ["سجل تاريخ البحث", userHistory.size],
    ["كاش المستخدمين المسجلين", registeredCache.size],
    ["أكثر الكلمات بحثًا (الذاكرة)", analyticsState.topWords.size],
    ["آخر بحث لكل مستخدم", lastUserSearchAt.size],
  ];
}

// ---- Error log (ring buffer + DO snapshot) ----
const errorLog = [];
const ERROR_LOG_MAX = 50;
function logError(env, error, context = {}) {
  const entry = { at: new Date().toISOString(), message: error instanceof Error ? error.message : String(error ?? "unknown"), stack: error instanceof Error ? String(error.stack ?? "").slice(0, 400) : "", ...context };
  errorLog.push(entry);
  if (errorLog.length > ERROR_LOG_MAX) errorLog.shift();
  console.error("captured error", JSON.stringify(entry).slice(0, 500));
}
async function flushErrorLog(env) {
  if (!env.USERS || !errorLog.length) return;
  const pending = [...errorLog];
  try {
    await storeCall(env, { op: "errorAppend", value: pending });
    errorLog.splice(0, pending.length);
  } catch { /* kept buffered (already capped at ERROR_LOG_MAX); the next flush retries */ }
}
async function readErrorLog(env) {
  const persisted = env.USERS ? ((await storeCall(env, { op: "get", key: "errors:recent" })).value ?? []) : [];
  return [...persisted, ...errorLog].slice(-20).reverse();
}

// ---- Per-user search history (in-memory ring + DO snapshot) ----
const userHistory = new Map();
const USER_HISTORY_MAX = 30;
function trackSearchHistory(userId, query) {
  const key = String(userId);
  const arr = userHistory.get(key) ?? [];
  arr.push({ q: String(query).slice(0, 80), at: new Date().toISOString() });
  if (arr.length > USER_HISTORY_MAX) arr.shift();
  userHistory.set(key, arr);
  if (userHistory.size > 8000) { const first = userHistory.keys().next().value; if (first) userHistory.delete(first); }
}
async function flushUserHistory(env) {
  if (!env.USERS || !userHistory.size) return;
  // Snapshot copies: entries tracked while the RPC is in flight must not
  // be dropped with the flushed ones.
  const pending = [...userHistory.entries()].map(([id, arr]) => [id, [...arr]]);
  try {
    await storeCall(env, { op: "historyAppend", value: Object.fromEntries(pending) });
    for (const [id, snapshot] of pending) {
      const current = userHistory.get(id);
      if (!current) continue;
      if (current.length <= snapshot.length) userHistory.delete(id);
      else userHistory.set(id, current.slice(snapshot.length));
    }
  } catch { /* kept buffered; the next flush retries (bounded by the caps) */ }
}
async function getUserHistory(env, userId) {
  const key = String(userId);
  let persisted = [];
  if (env.USERS) {
    const fresh = ((await storeCall(env, { op: "get", key: `history:${key}` })).value ?? null);
    if (Array.isArray(fresh) && fresh.length) persisted = fresh;
    else {
      // Legacy fallback: entries still in the old global snapshot.
      persisted = ((await storeCall(env, { op: "get", key: "history:snapshot" })).value ?? {})[key] ?? [];
    }
  }
  return [...persisted, ...(userHistory.get(key) ?? [])].slice(-20).reverse();
}

// ---- Live monitor: full per-user conversation log (admin only) ----
// Same batched pattern as userHistory: the log lives in memory per user
// and is flushed to the Durable Object in the background, so logging a
// message costs no extra Worker request and no DO write on the hot path.
// Only incoming private messages from non-admins are logged (text,
// commands, media + captions); the bot's own replies are not stored —
// they are deterministic answers to the logged message. Live forwarding
// is a separate toggle (/livemon).
const CONV_MAX_PER_USER = 100;
const CONV_MAX_USERS = 2000;
const CONV_ACTIVE_MAX = 200;
const convLog = new Map(); // userId -> [{ at, kind, text }]
const convActive = new Map(); // userId -> { name, at, count }
function convKindLabel(kind) {
  return {
    text: "",
    photo: "📷 صورة",
    video: "🎬 فيديو",
    voice: "🎤 رسالة صوتية",
    audio: "🎵 ملف صوتي",
    file: "📎 ملف",
    sticker: "😀 ملصق",
    location: "📍 موقع",
    contact: "👤 جهة اتصال",
    media: "📎 وسائط",
  }[kind] ?? "📎 وسائط";
}
function convLabelFor(message) {
  if (message?.text) return { kind: "text", text: String(message.text) };
  if (message?.caption) return { kind: "media", text: String(message.caption) };
  if (message?.photo) return { kind: "photo", text: "" };
  if (message?.video) return { kind: "video", text: "" };
  if (message?.voice) return { kind: "voice", text: "" };
  if (message?.audio) return { kind: "audio", text: "" };
  if (message?.document) return { kind: "file", text: "" };
  if (message?.sticker) return { kind: "sticker", text: String(message.sticker?.emoji ?? "") };
  if (message?.location) return { kind: "location", text: "" };
  if (message?.contact) return { kind: "contact", text: "" };
  return null;
}
function trackConvMessage(userId, name, message) {
  const label = convLabelFor(message);
  if (!label) return;
  const key = String(userId);
  const arr = convLog.get(key) ?? [];
  arr.push({ at: new Date().toISOString(), kind: label.kind, text: label.text.slice(0, 500) });
  if (arr.length > CONV_MAX_PER_USER) arr.splice(0, arr.length - CONV_MAX_PER_USER);
  convLog.set(key, arr);
  convActive.set(key, { name: String(name ?? "").slice(0, 40), at: Date.now(), count: (convActive.get(key)?.count ?? 0) + 1 });
  if (convLog.size > CONV_MAX_USERS) { const first = convLog.keys().next().value; if (first) { convLog.delete(first); convActive.delete(first); } }
}
async function flushConvLog(env) {
  if (!env.USERS || !convLog.size) return;
  const convs = Object.fromEntries([...convLog.entries()].map(([id, arr]) => [id, [...arr]]));
  const actives = Object.fromEntries([...convActive.entries()].map(([id, info]) => [id, { ...info }]));
  try {
    await storeCall(env, { op: "convAppend", value: { convs, actives } });
    for (const [id, snapshot] of Object.entries(convs)) {
      const current = convLog.get(id);
      if (!current) continue;
      if (current.length <= snapshot.length) convLog.delete(id);
      else convLog.set(id, current.slice(snapshot.length));
    }
    for (const [id, snapshot] of Object.entries(actives)) {
      const current = convActive.get(id);
      if (!current) continue;
      if ((current.count ?? 0) <= (snapshot.count ?? 0)) convActive.delete(id);
      else convActive.set(id, { ...current, count: (current.count ?? 0) - (snapshot.count ?? 0) });
    }
  } catch { /* kept buffered; the next flush retries */ }
}
async function getUserConv(env, userId) {
  const key = String(userId);
  const persisted = env.USERS ? ((await storeCall(env, { op: "get", key: `conv:${key}` })).value ?? []) : [];
  return [...persisted, ...(convLog.get(key) ?? [])].slice(-CONV_MAX_PER_USER);
}
async function getActiveConvUsers(env) {
  let persisted = {};
  try {
    persisted = env.USERS ? ((await storeCall(env, { op: "get", key: "conv:active" })).value ?? {}) : {};
  } catch (error) {
    // A failed store read must not silence /conversations: fall back to the
    // in-memory buffer only and let the report say so via the count.
    console.error("getActiveConvUsers store read failed", error instanceof Error ? error.message : "unknown error");
    persisted = {};
  }
  if (!persisted || typeof persisted !== "object" || Array.isArray(persisted)) persisted = {};
  const merged = { ...persisted };
  for (const [id, info] of convActive) {
    const at = info?.at ? new Date(info.at) : null;
    merged[id] = { name: info?.name, at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : new Date().toISOString(), count: (merged[id]?.count ?? 0) + (info?.count ?? 0) };
  }
  return Object.entries(merged).map(([id, v]) => {
    const at = v?.at ? new Date(v.at) : null;
    return { id, name: v?.name, at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : new Date(0).toISOString(), count: v?.count ?? 0 };
  }).sort((a, b) => new Date(b.at) - new Date(a.at));
}

// ---- Word suggestion box (public /suggest, admin approve/reject) ----
async function listSuggestions(env) {
  if (!env.USERS) return [];
  return (await storeCall(env, { op: "get", key: "suggestions:pending" })).value ?? [];
}
async function addSuggestion(env, userId, text) {
  if (!env.USERS) return null;
  const list = await listSuggestions(env);
  const entry = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, userId: String(userId), text: String(text).slice(0, 400), at: new Date().toISOString() };
  list.push(entry);
  await storeCall(env, { op: "put", key: "suggestions:pending", value: list.slice(-100) });
  return entry;
}
async function takeSuggestion(env, id) {
  if (!env.USERS) return null;
  const list = await listSuggestions(env);
  const idx = list.findIndex((s) => s.id === id);
  if (idx < 0) return null;
  const [entry] = list.splice(idx, 1);
  await storeCall(env, { op: "put", key: "suggestions:pending", value: list });
  return entry;
}

// ---- Dictionary stats ----
function dictionaryStats(voiceIds = new Set()) {
  const byKind = new Map(); const byOrigin = new Map(); let missingVoice = 0; let withVoice = 0;
  for (const record of records) {
    if (record._deleted) continue;
    byKind.set(String(record.kind ?? "—"), (byKind.get(String(record.kind ?? "—")) ?? 0) + 1);
    byOrigin.set(String(record.origin ?? "—"), (byOrigin.get(String(record.origin ?? "—")) ?? 0) + 1);
    if (record.id != null && voiceIds.has(Number(record.id))) withVoice += 1; else missingVoice += 1;
  }
  const top = [...records].filter((r) => !r._deleted).sort((a, b) => Number(b.id ?? 0) - Number(a.id ?? 0)).slice(0, 10);
  return { total: records.filter((r) => !r._deleted).length, byKind: [...byKind.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8), byOrigin: [...byOrigin.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8), withVoice, missingVoice, recent: top };
}

// ---- Duplicate detection (exact normalized coptic + exact normalized meaning) ----
function findDuplicates() {
  const byCoptic = new Map();
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (record._deleted) continue;
    const key = normalize(record.coptic);
    if (!key) continue;
    (byCoptic.get(key) ?? byCoptic.set(key, []).get(key)).push({ index: i, coptic: record.coptic, meaning: String(record.meaning ?? "").slice(0, 40), row: i + 2 });
  }
  return [...byCoptic.values()].filter((g) => g.length > 1).sort((a, b) => b.length - a.length).slice(0, 15);
}

// ---- Force resync: refetch dictionary.json from GitHub raw and repopulate records ----
const DICTIONARY_RAW_URL = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/data/dictionary.json`;
async function resyncDictionary(env) {
  const response = await fetch(DICTIONARY_RAW_URL, { headers: { "user-agent": "coptic-dictionary-bot" } });
  if (!response.ok) throw new Error(`GitHub raw returned ${response.status}`);
  const fetched = await response.json();
  if (!Array.isArray(fetched) || !fetched.length) throw new Error("fetched dictionary is empty");
  records.length = 0;
  records.push(...fetched);
  SEARCH_INDEX_CACHE.clear();
  return { count: fetched.length };
}

// ============================================================================
// Batch 2 admin features
// ============================================================================
// Custom rate limit (admin-adjustable, DO-stored, cached in memory).
const rateLimitCache = { value: null, at: 0 };
async function customRateLimit(env) {
  const v = await cachedDoGet(env, "ratelimit:max", rateLimitCache, null);
  return Number(v) > 0 ? Number(v) : RATE_LIMIT_MAX;
}
// Gamification: points per search + day streak; in-memory buffer flushed to DO.
const gamifyCache = { value: null, at: 0 };
const gamifyScores = new Map(); // userId -> { points, name, lastDay, streak }
let gamifyFlushAt = 0;
async function gamifyOn(env) { return Boolean(await cachedDoGet(env, "gamify:on", gamifyCache, false)); }
function trackGamify(userId, name) {
  const key = String(userId);
  const today = utcDay();
  const entry = gamifyScores.get(key) ?? { points: 0, name: String(name ?? "").slice(0, 40), lastDay: "", streak: 0 };
  entry.points += 1;
  if (entry.lastDay !== today) {
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    entry.streak = entry.lastDay === yesterday ? (entry.streak ?? 0) + 1 : 1;
    entry.lastDay = today;
  }
  gamifyScores.set(key, entry);
  if (gamifyScores.size > 5000) { const first = gamifyScores.keys().next().value; if (first) gamifyScores.delete(first); }
}
async function flushGamify(env) {
  if (!env.USERS || !gamifyScores.size) return;
  const now = Date.now();
  if (now - gamifyFlushAt < 60000) return;
  gamifyFlushAt = now;
  const pending = Object.fromEntries([...gamifyScores.entries()].map(([key, e]) => [key, { ...e }]));
  try {
    await storeCall(env, { op: "gamifyAdd", value: pending });
    for (const [key, snapshot] of Object.entries(pending)) {
      const current = gamifyScores.get(key);
      if (!current) continue;
      // Points accrued while the RPC was in flight stay buffered.
      if ((current.points ?? 0) <= (snapshot.points ?? 0)) gamifyScores.delete(key);
      else gamifyScores.set(key, { ...current, points: (current.points ?? 0) - (snapshot.points ?? 0), streak: Math.max(current.streak ?? 0, snapshot.streak ?? 0), lastDay: current.lastDay || snapshot.lastDay, name: current.name || snapshot.name });
    }
  } catch { /* kept buffered; the next flush retries */ }
}
async function leaderboardTop(env, n = 10) {
  const persisted = env.USERS ? ((await storeCall(env, { op: "get", key: "gamify:scores" })).value ?? {}) : {};
  for (const [key, e] of gamifyScores) {
    const prev = persisted[key] ?? { points: 0, name: e.name };
    persisted[key] = { ...prev, points: (prev.points ?? 0) + e.points, name: e.name || prev.name };
  }
  return Object.entries(persisted).sort((a, b) => (b[1].points ?? 0) - (a[1].points ?? 0)).slice(0, n);
}
// API keys (DO-stored set) + in-memory per-key rate limit.
const apiKeyCache = { value: null, at: 0 };
const apiKeyHits = new Map();
async function validApiKey(env, key) {
  const keys = await cachedDoGet(env, "apikeys:list", apiKeyCache, []);
  return Array.isArray(keys) && keys.includes(String(key));
}
function apiKeyAllowed(key) {
  const now = Date.now(); const k = String(key);
  const bucket = apiKeyHits.get(k) ?? { at: now, count: 0 };
  if (now - bucket.at > 60000) { bucket.at = now; bucket.count = 0; }
  bucket.count += 1; apiKeyHits.set(k, bucket);
  return bucket.count <= 120;
}
// Referral links: count new users per campaign.
async function trackReflink(env, campaign) {
  if (!env.USERS || !campaign) return;
  const key = `reflinks:${String(campaign).slice(0, 30)}`;
  try {
    const current = (await storeCall(env, { op: "get", key })).value ?? 0;
    await storeCall(env, { op: "put", key, value: current + 1 });
  } catch {}
}
// Spam suspects (users who repeatedly hit the rate limit).
const spamSuspects = new Set();
function markSpamSuspect(userId) { spamSuspects.add(String(userId)); if (spamSuspects.size > 500) spamSuspects.clear(); }
// Anki export: Front=Coptic, Back=meaning+pronunciation+origin.
async function exportAnki(env, chatId) {
  const rows = [["#separator:Comma"], ["#html:true"], ["#columns:Front,Back"], ["Front", "Back"]];
  for (const record of records) {
    if (record._deleted) continue;
    const front = String(record.coptic ?? "").replaceAll('"', '""');
    const back = [record.meaning, record.pronunciation ? `(${record.pronunciation})` : "", record.origin].filter(Boolean).join(" — ").replaceAll('"', '""');
    if (front) rows.push([`"${front}"`, `"${back}"`]);
    if (rows.length > 20000) break;
  }
  const csv = rows.map((r) => r.join(",")).join("\n");
  const stamp = new Date().toISOString().slice(0, 10);
  await sendTextFile(env, chatId, `coptic-anki-${stamp}.csv`, csv, `🃏 تصدير Anki: ${rows.length - 4} بطاقة.`, "text/csv");
}

// Admin uploads a voice/audio file; the bot downloads it, base64-encodes it, and calls the
// existing Apps Script "upload" action (which requires audio_base64).
async function uploadAdminAudio(env, message, userId, admin) {
  const fileId = message.voice?.file_id ?? message.audio?.file_id;
  const word = String(admin?.adminFlow?.word ?? "");
  const info = await telegram(env, "getFile", { file_id: fileId });
  if (!info?.ok) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ تعذّر الحصول على ملف الصوت من تيليجرام." }); return; }
  const fileResp = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${info.result.file_path}`);
  if (!fileResp.ok) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ تعذّر تنزيل ملف الصوت." }); return; }
  const bytes = new Uint8Array(await fileResp.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  const base64 = btoa(binary);
  const config = await driveConfig(env);
  if (!config) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ لم يتم ربط Google Sheets/Drive." }); return; }
  let result;
  try {
    result = await callAppsScript(config, {
      action: "upload", word, audio_base64: base64,
      mime: message.voice ? "audio/ogg" : (message.audio?.mime_type ?? "audio/mpeg"),
      duration: message.voice?.duration ?? message.audio?.duration ?? 0,
      by: { id: String(userId), name: String(admin?.name ?? ""), username: message.from?.username ?? "" },
    });
  } catch (error) { result = { ok: false, error: error instanceof Error ? error.message : "unknown" }; }
  if (result?.ok) {
    await clearAdminFlow(env, userId);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم رفع الصوت لكلمة «${escapeHtml(word.slice(0, 40))}» إلى Drive وورقة upload.` });
  } else {
    const err = String(result?.error ?? "");
    if (err.includes("unknown action") || err.includes("audio_base64")) await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ نسخة Apps Script قديمة — انشر Code.gs مرة أخرى." });
    else await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `❌ فشل الرفع: ${err}` });
  }
}

async function flushUsage(env, day, count, byPath) {
  try {
    const result = await storeCall(env, { op: "usage", profile: { day }, limit: count, detail: { byPath: byPath ?? {} } });
    if (result?.alert) {
      const percent = Math.round((result.total / DAILY_REQUEST_LIMIT) * 100);
      await notifyAdmins(env, `⚠️ <b>تنبيه الاستخدام</b>\nوصلت طلبات اليوم إلى ${Number(result.total).toLocaleString("en-US")} من ${DAILY_REQUEST_LIMIT.toLocaleString("en-US")} (${percent}%).\nعند الوصول للحد يتوقف البوت حتى تصفير العدّاد. أرسل /usage للتفاصيل.`);
    }
  } catch (error) {
    console.error("Usage count failed", error instanceof Error ? error.message : "unknown error");
  }
}

// Called for every Worker request the Worker receives. /usage tracks
// Worker requests only — poller chat costs zero of those, so the counter
// never moves when chatting. The per-path breakdown (byPath) is flushed
// with the same batched write. Alarms are NOT counted here (a spaced-out
// message wakes its own alarm, so counting them still climbed ~1 per
// message — seen 2026-11-14); alarms/messages are tracked separately in
// the DO's usage-poll:<day> record for the detailed /usage report.
function countRequest(env, ctx, pathname) {
  if (!env.USERS) return;
  const day = utcDay();
  const now = Date.now();
  const kind = usageKindForPath(pathname);
  if (usageState.day && usageState.day !== day && usageState.pending) {
    const previous = { day: usageState.day, count: usageState.pending, byPath: usageState.byPath };
    usageState.pending = 0;
    usageState.byPath = {};
    inBackground(ctx, flushUsage(env, previous.day, previous.count, previous.byPath));
  }
  usageState.day = day;
  usageState.pending += 1;
  usageState.byPath[kind] = (usageState.byPath[kind] ?? 0) + 1;
  if (usageState.pending >= USAGE_FLUSH_EVERY || now - usageState.flushedAt >= USAGE_FLUSH_MS) {
    const count = usageState.pending;
    const byPath = usageState.byPath;
    usageState.pending = 0;
    usageState.byPath = {};
    usageState.flushedAt = now;
    inBackground(ctx, flushUsage(env, day, count, byPath));
  }
}

async function sendUsageReport(env, chatId) {
  if (!env.USERS) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "العدّاد يحتاج تخزين المستخدمين (Durable Object) وهو غير مفعّل." });
    return;
  }
  const report = await storeCall(env, { op: "usageReport", limit: 8 });
  const today = utcDay();
  const rows = report.days.map((item) => ({ ...item }));
  const todayRow = rows.find((item) => item.day === today);
  const pending = usageState.day === today ? usageState.pending : 0;
  if (todayRow) todayRow.count += pending;
  else rows.unshift({ day: today, count: pending });
  const used = rows.find((item) => item.day === today).count;
  const remaining = Math.max(0, DAILY_REQUEST_LIMIT - used);
  const nextReset = new Date(`${today}T00:00:00Z`);
  nextReset.setUTCDate(nextReset.getUTCDate() + 1);
  const resetAt = new Intl.DateTimeFormat("ar-EG", { timeZone: "Africa/Cairo", hour: "2-digit", minute: "2-digit" }).format(nextReset);
  const fmt = (value) => Number(value).toLocaleString("en-US");
  // Detailed breakdown: stored (flushed) Worker requests by path + the
  // still-pending in-memory part, so the detail is exact at report time.
  const byPath = { ...(report.detail?.byPath ?? {}) };
  if (usageState.day === today) {
    for (const [kind, count] of Object.entries(usageState.byPath)) byPath[kind] = (byPath[kind] ?? 0) + count;
  }
  const pathLines = Object.entries(USAGE_PATH_LABELS)
    .filter(([kind]) => (byPath[kind] ?? 0) > 0)
    .map(([kind, label]) => `• ${label}: ${fmt(byPath[kind])}`);
  const poll = report.poll ?? {};
  // DO duration cannot be measured from inside the bot — Cloudflare only
  // shows it on the dashboard. While the poller loop runs the DO is awake
  // ~24h/day at 128MB, i.e. ~10,800 of the 13,000 free GB-s/day (83%),
  // and that figure barely moves with student count. Labelled as an
  // estimate so it is never mistaken for a live measurement.
  const durationLine = report.pollerOn
    ? "• مدة تشغيل الـDO (تقدير ليوم كامل): ~10,800 من 13,000 GB-s ‏(83%) — الرقم الدقيق في لوحة كلاودفلير بس"
    : "• مدة تشغيل الـDO: ≈ 0 (البولر متوقف، الـDO نايم)";
  const lines = [
    `📊 <b>طلبات البوت اليوم</b> (UTC ${today})`,
    `المستخدَم: <b>${fmt(used)}</b> من ${fmt(DAILY_REQUEST_LIMIT)} (${((used / DAILY_REQUEST_LIMIT) * 100).toFixed(1)}%)`,
    `المتبقي: <b>${fmt(remaining)}</b>`,
    `يتصفّر العدّاد الساعة ${resetAt} بتوقيت القاهرة`,
    "",
    "<b>🔍 تفصيل طلبات ووركر اليوم:</b>",
    ...(pathLines.length ? pathLines : ["• لا توجد طلبات ووركر مسجلة بعد اليوم"]),
    "",
    "<b>💬 الشات عبر البولر (صفر طلبات ووركر):</b>",
    `• رسائل تم استلامها اليوم: <b>${fmt(poll.messages ?? 0)}</b>`,
    `• استيقاظات الـDO اليوم: <b>${fmt(poll.alarms ?? 0)}</b>`,
    durationLine,
    "",
    "⏰ تك كل 5 دقايق: 288/يوم ثابت — في عدّاد كلاودفلير، مش في العدّاد ده",
    "📦 R2 (فيديوهات وصور الدروس): عمليات الشهر مش متاحة من البوت — بتتشاف في لوحة كلاودفلير",
    "",
    "<b>آخر الأيام:</b>",
    ...rows.slice(0, 7).map((item) => `${item.day}: ${fmt(item.count)}`),
    "",
    "العدّاد تقديري ويحسب طلبات ووركر فقط. الشات عبر البولر لا يستهلك طلبات ووركر إطلاقًا، فالرد على رسالة لا يحرّك العدّاد. سأنبّهك تلقائيًا عند 50% و80% و95%.",
  ];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
}

// ---- Pro feature: usage analytics report (searches/commands/inline + top searched words) ----
async function sendAnalyticsReport(env, chatId) {
  const report = await readAnalyticsReport(env);
  const fmt = (value) => Number(value).toLocaleString("en-US");
  const topLines = report.topWords.length
    ? report.topWords.map(([word, count], i) => `${i + 1}. ${escapeHtml(word.slice(0, 50))} — ${fmt(count)}`).join("\n")
    : "لا توجد عمليات بحث مسجلة بعد.";
  const lines = [
    "📈 <b>تحليلات الاستخدام</b>",
    `عمليات البحث: <b>${fmt(report.searches)}</b>`,
    `الأوامر: <b>${fmt(report.commands)}</b>`,
    `Inline: <b>${fmt(report.inline)}</b>`,
    "",
    "<b>أكثر الكلمات بحثًا:</b>",
    topLines,
  ];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
}

// ---- Pro feature: dictionary audit log report ----
async function sendAuditLogReport(env, chatId) {
  const entries = await readAuditLog(env);
  if (!entries.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "📋 سجل التدقيق فارغ؛ لم تتم أي تعديلات على القاموس بعد." }); return; }
  const lines = ["📋 <b>سجل تدقيق تعديلات القاموس</b> (آخر 30):", ""];
  for (const entry of entries) {
    const action = entry.action === "dictionary_append" ? "➕ إضافة صف" : "✏️ تعديل عمود";
    const detail = entry.action === "dictionary_append"
      ? `صف ${entry.row}: ${escapeHtml(String(entry.coptic ?? "").slice(0, 40))}`
      : `صف ${entry.row} [${escapeHtml(String(entry.coptic ?? "").slice(0, 30))}] — ${escapeHtml(String(entry.column ?? ""))}: «${escapeHtml(String(entry.old ?? "").slice(0, 25))}» → «${escapeHtml(String(entry.new ?? "").slice(0, 25))}»`;
    lines.push(`• ${entry.at?.slice(0, 19) ?? ""} ${action} (${entry.userId ?? "?"})\n  ${detail}`);
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}

// ---- Pro feature: export dictionary.json / users CSV as files ----
async function exportDictionary(env, chatId) {
  const snapshot = JSON.stringify(records, null, 1);
  const stamp = new Date().toISOString().slice(0, 10);
  await sendTextFile(env, chatId, `dictionary-${stamp}.json`, snapshot, `📦 تصدير القاموس: ${records.length.toLocaleString("en-US")} سجل.`);
}
async function exportUsersCsv(env, chatId) {
  if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ تخزين المستخدمين غير مفعّل." }); return; }
  const rows = [["user_id", "name", "username", "first_seen", "registered_at", "blocked"]];
  let cursor = null;
  for (;;) {
    const page = await storeCall(env, { op: "userpage", limit: 200, ...(cursor ? { cursor } : {}) });
    for (const { id, record } of page.users ?? []) {
      rows.push([id, record?.name ?? "", record?.username ?? "", record?.firstSeen ?? "", record?.registeredAt ?? "", record?.blocked ? "yes" : "no"]);
    }
    cursor = page.next;
    if (!cursor || rows.length > 5000) break;
  }
  const csv = rows.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n");
  const stamp = new Date().toISOString().slice(0, 10);
  await sendTextFile(env, chatId, `users-${stamp}.csv`, csv, `👥 تصدير المستخدمين: ${rows.length - 1} مستخدم.`, "text/csv");
}

// ---- Pro feature: backup snapshot of the dictionary (sent as file to admin) ----
async function sendBackup(env, chatId) {
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  const payload = { backedUpAt: new Date().toISOString(), recordsCount: records.length, records };
  await sendTextFile(env, chatId, `backup-dictionary-${stamp}.json`, JSON.stringify(payload), `💾 نسخة احتياطية من القاموس (${records.length.toLocaleString("en-US")} سجل).`);
}

// ---- Admin feature: users list / user info ----
async function sendUsersList(env, chatId, query) {
  if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ تخزين المستخدمين غير مفعّل." }); return; }
  const q = normalize(query);
  const page = await storeCall(env, { op: "userpage", limit: 60 });
  const bans = await bannedSet(env);
  const lines = [`👥 <b>المستخدمون</b> (آخر ${page.users.length} من إجمالي أكبر):`, ""];
  for (const { id, record } of page.users ?? []) {
    if (q && !normalize(`${record?.name ?? ""} ${record?.username ?? ""} ${id}`).includes(q)) continue;
    const bannedTag = bans[id] || record?.blocked ? " 🚫" : "";
    lines.push(`• <code>${escapeHtml(id)}</code> — ${escapeHtml(String(record?.name ?? record?.tgName ?? "بدون اسم").slice(0, 30))}${record?.username ? ` (@${escapeHtml(record.username)})` : ""}${bannedTag}`);
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}
async function sendUserInfo(env, chatId, id) {
  if (!/^\d+$/u.test(id)) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ الاستخدام: /userinfo <user_id>" }); return; }
  const user = await getUser(env, id);
  const history = await getUserHistory(env, id);
  const bans = await bannedSet(env);
  const lines = [
    `👤 <b>معلومات المستخدم</b> <code>${escapeHtml(id)}</code>`,
    `الاسم: ${escapeHtml(String(user?.name ?? "—"))}`,
    `Username: ${user?.username ? "@" + escapeHtml(user.username) : "—"}`,
    `انضم: ${escapeHtml(String(user?.firstSeen ?? user?.registeredAt ?? "—"))}`,
    `محظور: ${bans[id] || user?.blocked ? "🚫 نعم" : "لا"}`,
    `آخر عمليات البحث (${history.length}):`,
    ...history.slice(0, 10).map((h) => `• ${h.at?.slice(11, 16) ?? ""} ${escapeHtml(String(h.q ?? "").slice(0, 50))}`),
  ];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
}

// ---- Admin feature: dictionary stats ----
async function sendDictStats(env, chatId) {
  const voiceIds = env.USERS ? new Set((await storeCall(env, { op: "voiceIds" })).ids ?? []) : new Set();
  const stats = dictionaryStats(voiceIds);
  const fmt = (n) => Number(n).toLocaleString("en-US");
  const lines = [
    "📚 <b>إحصائيات القاموس</b>",
    `إجمالي الكلمات: <b>${fmt(stats.total)}</b>`,
    `لها صوت: <b>${fmt(stats.withVoice)}</b>`,
    `ناقصة صوت: <b>${fmt(stats.missingVoice)}</b>`,
    "",
    "<b>التوزيع حسب النوع (kind):</b>",
    ...stats.byKind.map(([k, v]) => `• ${escapeHtml(k)}: ${fmt(v)}`),
    "",
    "<b>آخر 10 كلمات مضافة (حسب المعرّف):</b>",
    ...stats.recent.map((r) => `• ${escapeHtml(String(r.coptic ?? "—").slice(0, 30))} — ${escapeHtml(String(r.meaning ?? "").slice(0, 30))}`),
  ];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}

// ---- Admin feature: error log report ----
async function sendErrorLogReport(env, chatId) {
  const entries = await readErrorLog(env);
  if (!entries.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ سجل الأخطاء فارغ." }); return; }
  const lines = ["⚠️ <b>آخر الأخطاء الملتقطة:</b>", ""];
  for (const e of entries) lines.push(`• ${e.at?.slice(0, 19) ?? ""} [${escapeHtml(String(e.where ?? "?"))}] ${escapeHtml(String(e.message ?? "").slice(0, 120))}`);
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}

// ---- Admin feature: duplicate words report ----
async function sendDuplicatesReport(env, chatId) {
  const groups = findDuplicates();
  if (!groups.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ لم أجد كلمات مكررة (بناءً على الكلمة القبطية بعد التطبيع)." }); return; }
  const lines = [`🔁 <b>كلمات مكررة محتملة</b> (${groups.length} مجموعة):`, ""];
  for (const group of groups.slice(0, 10)) {
    lines.push(`<b>مجموعة ${group.length} كلمات:</b>`);
    for (const item of group) lines.push(`• صف ${item.row}: ${escapeHtml(String(item.coptic).slice(0, 30))} — ${escapeHtml(item.meaning)}`);
    lines.push("");
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}

// ---- Batch 4 admin reports: integrity, top users, hourly, missing pronounce/audio, find empty, live searches, admin audit ----
async function sendIntegrityReport(env, chatId) {
  let missingCoptic = 0, missingMeaning = 0, missingPron = 0, missingId = 0, emptyFields = new Map();
  const fields = ["coptic", "greek", "pronunciation", "english", "phonetic", "arabic_pronunciation", "kind", "gender", "meaning"];
  for (const rec of records) {
    if (rec._deleted) continue;
    if (!String(rec.coptic ?? "").trim()) missingCoptic += 1;
    if (!String(rec.meaning ?? "").trim()) missingMeaning += 1;
    if (!String(rec.pronunciation ?? "").trim()) missingPron += 1;
    if (!String(rec.id ?? "").trim()) missingId += 1;
    for (const f of fields) if (!String(rec[f] ?? "").trim()) emptyFields.set(f, (emptyFields.get(f) ?? 0) + 1);
  }
  const lines = [
    "🔍 <b>تقرير سلامة القاموس</b>", "",
    `📚 إجمالي السجلات: <b>${records.length.toLocaleString("en-US")}</b>`,
    `❌ كلمة قبطية ناقصة: <b>${missingCoptic}</b>`,
    `❌ معنى ناقص: <b>${missingMeaning}</b>`,
    `🔇 بدون نطق: <b>${missingPron}</b>`,
    `🆔 بدون معرّف صوت: <b>${missingId}</b>`, "",
    "<b>الحقول الفاضية:</b>",
    ...[...emptyFields.entries()].sort((a, b) => b[1] - a[1]).map(([f, n]) => `• ${f}: ${n}`),
  ];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}
async function sendTopUsersReport(env, chatId) {
  if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ غير مفعّل (لا يوجد تخزين مستخدمين)." }); return; }
  const all = await storeCall(env, { op: "userpage", limit: 500 });
  const users = (all.users ?? []).map(({ id, record }) => ({ id, searches: Number(record?.searches ?? record?.searchCount ?? 0), name: record?.name ?? record?.tgName ?? "—", username: record?.username ?? "" })).filter((u) => u.searches > 0).sort((a, b) => b.searches - a.searches).slice(0, 20);
  if (!users.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "📭 لا توجد بيانات بحث بعد." }); return; }
  const lines = ["🏆 <b>أكثر المستخدمين نشاطًا</b>", "", ...users.map((u, i) => `${i + 1}. <code>${escapeHtml(u.id)}</code> — ${escapeHtml(String(u.name).slice(0, 25))}${u.username ? ` (@${escapeHtml(u.username)})` : ""}: <b>${u.searches}</b> بحث`)];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}
async function sendHourlyReport(env, chatId) {
  const hours = new Map();
  for (const s of recentSearches) { const h = new Date(s.at).getHours(); hours.set(h, (hours.get(h) ?? 0) + 1); }
  if (!hours.size) { await telegram(env, "sendMessage", { chat_id: chatId, text: "📭 لا توجد عمليات بحث مسجلة في الجلسة الحالية." }); return; }
  const max = Math.max(...hours.values());
  const lines = ["🕐 <b>توزيع البحث حسب الساعة</b> (الجلسة الحالية)", ""];
  for (let h = 0; h < 24; h += 1) {
    const n = hours.get(h) ?? 0;
    if (n === 0 && ![0, 6, 12, 18].includes(h)) continue;
    const bar = "█".repeat(Math.round((n / max) * 12));
    lines.push(`${String(h).padStart(2, "0")}:00 ${bar} ${n}`);
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}
async function sendMissingPronounceReport(env, chatId, limit = 30) {
  const missing = records.filter((r) => !r._deleted && !String(r.pronunciation ?? "").trim()).slice(0, limit);
  const total = records.filter((r) => !r._deleted && !String(r.pronunciation ?? "").trim()).length;
  if (!total) { await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ كل الكلمات لها نطق." }); return; }
  const lines = [`🔇 <b>كلمات بدون نطق</b>: ${total} (عرض أول ${missing.length})`, "", ...missing.map((r, i) => `${i + 1}. صف ${records.indexOf(r) + 2}: <b>${escapeHtml(String(r.coptic ?? "—").slice(0, 30))}</b> — ${escapeHtml(String(r.meaning ?? "").slice(0, 50))}`)];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}
async function sendMissingAudioReport(env, chatId, limit = 30) {
  const manifest = await loadAudioManifest(env).catch(() => ({}));
  const have = new Set(Object.keys(manifest ?? {}));
  const missing = records.filter((r) => !r._deleted && String(r.pronunciation ?? "").trim() && !have.has(String(r.id ?? ""))).slice(0, limit);
  const total = records.filter((r) => !r._deleted && String(r.pronunciation ?? "").trim() && !have.has(String(r.id ?? ""))).length;
  if (!total) { await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ كل الكلمات ذات النطق لها صوت." }); return; }
  const lines = [`🔊 <b>كلمات لها نطق لكن بدون صوت</b>: ${total} (عرض أول ${missing.length})`, "", ...missing.map((r, i) => `${i + 1}. <b>${escapeHtml(String(r.coptic ?? "—").slice(0, 30))}</b> — ${escapeHtml(String(r.meaning ?? "").slice(0, 50))}`)];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}
async function sendFindEmptyReport(env, chatId, fieldArg, limit = 30) {
  const fieldMap = { a: "coptic", b: "greek", c: "pronunciation", d: "english", e: "phonetic", f: "arabic_pronunciation", g: "kind", h: "gender", i: "meaning" };
  const field = fieldMap[String(fieldArg ?? "").toLowerCase()] || (DICTIONARY_LOCAL_FIELDS.includes(fieldArg) ? fieldArg : null);
  if (!field) { await telegram(env, "sendMessage", { chat_id: chatId, text: `✏️ الاستخدام: /findempty <حقل A-I أو اسم الحقل>\nالحقول: ${Object.entries(fieldMap).map(([k, v]) => `${k}=${v}`).join(", ")}` }); return; }
  const missing = records.filter((r) => !r._deleted && !String(r[field] ?? "").trim()).slice(0, limit);
  const total = records.filter((r) => !r._deleted && !String(r[field] ?? "").trim()).length;
  if (!total) { await telegram(env, "sendMessage", { chat_id: chatId, text: `✅ لا توجد خلايا فاضية في الحقل «${field}».` }); return; }
  const lines = [`📭 <b>سجلات فاضية في الحقل «${field}»</b>: ${total} (عرض أول ${missing.length})`, "", ...missing.map((r, i) => `${i + 1}. صف ${records.indexOf(r) + 2}: <b>${escapeHtml(String(r.coptic ?? "—").slice(0, 30))}</b>`)];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}
async function sendLiveSearchesReport(env, chatId) {
  if (!recentSearches.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "📭 لا توجد عمليات بحث في الجلسة الحالية." }); return; }
  const lines = ["🔴 <b>آخر عمليات البحث المباشرة</b>", "", ...recentSearches.slice(-20).reverse().map((s) => `• [${new Date(s.at).toLocaleTimeString("en-GB")}] <code>${escapeHtml(s.userId)}</code> ${escapeHtml(s.name ? `(${s.name})` : "")}: ${escapeHtml(s.query)}`)];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}
async function toggleLiveMonitor(env, chatId) {
  const on = !(await liveMonitorOn(env));
  await setLiveMonitor(env, on);
  await logAdminAction(env, chatId, "livemon", on ? "on" : "off");
  await telegram(env, "sendMessage", { chat_id: chatId, text: on ? "🔴 تم تشغيل المراقبة المباشرة — ستصلك رسائل المستخدمين فور وصولها، مع زر «↩️ رد سريع» للرد عليهم مباشرة. أوقفها بـ /livemon." : "⚪ تم إيقاف المراقبة المباشرة — لن تصلك رسائل المستخدمين لحظيًا. المحادثات تظل محفوظة وتُراجَع بـ /conversations و /userchat." });
}
async function sendConversationsReport(env, chatId) {
  // Never fail silently: the admin must always get a reply (report, empty
  // notice, or an explicit error). A throw here used to be swallowed by the
  // poller, leaving /conversations with no reply at all (open since 8 Nov).
  try {
    const users = await getActiveConvUsers(env);
    if (!users.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "📭 لا توجد محادثات محفوظة بعد — تظهر هنا بعد أول رسالة من أي مستخدم." }); return; }
    const lines = ["👥 <b>المحادثات الأخيرة</b> (الأحدث أولًا)", "", ...users.slice(0, 20).map((u) => {
      const when = new Date(u.at);
      const whenText = Number.isNaN(when.getTime()) ? "—" : when.toLocaleString("en-GB");
      return `• <b>${escapeHtml(u.name || "بدون اسم")}</b> (<code>${escapeHtml(u.id)}</code>) — ${u.count} رسالة، آخرها ${whenText}`;
    }), "", "لعرض محادثة كاملة: /userchat <id>"];
    const sent = await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
    if (!sent?.ok) {
      logError(env, new Error(`conversations send failed: ${sent?.description ?? "unknown"}`), { where: "conversations" });
      await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ تعذّر إرسال تقرير المحادثات — حاول مرة أخرى." });
    }
  } catch (error) {
    logError(env, error, { where: "conversations" });
    await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ تعذّر تحميل المحادثات: ${escapeHtml(error instanceof Error ? error.message : "خطأ غير معروف")}` }).catch(() => null);
  }
}
async function sendUserChatReport(env, chatId, arg) {
  // Same never-silent rule as /conversations: always reply, even on error.
  try {
    const id = String(arg ?? "").split(/\s+/u)[0] ?? "";
    if (!/^\d+$/u.test(id)) { await telegram(env, "sendMessage", { chat_id: chatId, text: "✏️ الاستخدام: /userchat <id>\nمثال: /userchat 123456789" }); return; }
    const entries = await getUserConv(env, id);
    if (!entries.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: `📭 لا توجد رسائل محفوظة للمستخدم <code>${escapeHtml(id)}</code> بعد.`, parse_mode: "HTML" }); return; }
    const user = await getUser(env, id).catch(() => null);
    const name = user?.name || "";
    const lines = [`💬 <b>محادثة ${escapeHtml(name)}</b> (<code>${escapeHtml(id)}</code>) — آخر ${entries.length} رسالة`, ""];
    for (const e of entries.slice(-30)) {
      const time = new Date(e.at);
      const timeText = Number.isNaN(time.getTime()) ? "—" : time.toLocaleTimeString("en-GB");
      const label = e.kind === "text" ? escapeHtml(e.text) : `${convKindLabel(e.kind)}${e.text ? ` ${escapeHtml(e.text)}` : ""}`;
      lines.push(`[${timeText}] ${label}`);
    }
    await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
  } catch (error) {
    logError(env, error, { where: "userchat" });
    await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ تعذّر تحميل المحادثة: ${escapeHtml(error instanceof Error ? error.message : "خطأ غير معروف")}` }).catch(() => null);
  }
}
async function sendAdminAuditReport(env, chatId) {
  const list = await readAdminAudit(env);
  if (!list.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "📭 لا توجد إجراءات إدارية مسجلة بعد." }); return; }
  const lines = ["📋 <b>سجل إجراءات الأدمن</b> (آخر 30)", "", ...list.slice(0, 30).map((e) => `• ${escapeHtml(e.at?.slice(0, 19) ?? "")} <code>${escapeHtml(e.admin)}</code>: <b>${escapeHtml(e.action)}</b>${e.detail ? ` — ${escapeHtml(e.detail)}` : ""}`)];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}
async function exportSearchHistoryCsv(env, chatId) {
  const rows = [["timestamp", "user_id", "user_name", "query"]];
  for (const s of recentSearches) rows.push([new Date(s.at).toISOString(), s.userId, s.name, s.query]);
  const csv = "\uFEFF" + rows.map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  await sendTextFile(env, chatId, "search_history.csv", csv, "📥 تم تصدير سجل البحث (الجلسة الحالية).", "text/csv");
}
async function resetAnalyticsData(env, chatId) {
  if (env.USERS) await storeCall(env, { op: "put", key: "analytics:snapshot", value: { searches: 0, commands: 0, inline: 0, topWords: [], updatedAt: new Date().toISOString() } });
  analyticsState.searches = 0; analyticsState.commands = 0; analyticsState.inline = 0; analyticsState.topWords.clear();
  recentSearches.length = 0;
  await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ تم تصفير التحليلات وسجل البحث المباشر." });
}
async function importUserIds(env, chatId, rawText) {
  if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ تخزين المستخدمين غير مفعّل." }); return; }
  const ids = [...new Set((rawText.match(/\d{5,}/g) ?? []).map(String))].slice(0, 5000);
  if (!ids.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ لم أجد أي معرّفات صالحة (أرقام من 5 أرقام فأكثر)." }); return; }
  await telegram(env, "sendMessage", { chat_id: chatId, text: `⏳ جارٍ استيراد ${ids.length} مستخدم…` });
  const result = await storeCall(env, { op: "bulk_import_users", ids }).catch((e) => ({ error: String(e) }));
  await logAdminAction(env, chatId, "importusers", `${ids.length} ids`);
  if (result?.error) { await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ فشل الاستيراد: ${result.error}` }); return; }
  await telegram(env, "sendMessage", { chat_id: chatId, text: `✅ تم الاستيراد: ${result?.imported ?? ids.length} مستخدم جديد${result?.skipped ? ` (تم تخطي ${result.skipped} مسجلين مسبقًا)` : ""}.\nالآن يمكنك استخدام /broadcast وسيصل لجميعهم.` });
}
async function importFromSheet(env, chatId, arg) {
  if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ تخزين المستخدمين غير مفعّل." }); return; }
  const parts = arg.split(/\s+/u);
  const url = parts[0];
  const sheetName = parts.slice(1).join(" ") || "bot";
  const sheetIdMatch = url.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
  if (!sheetIdMatch) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ رابط الورقة غير صالح. استخدم رابط docs.google.com/spreadsheets/d/..." }); return; }
  const sheetId = sheetIdMatch[1];
  const csvUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}`;
  await telegram(env, "sendMessage", { chat_id: chatId, text: `⏳ جارٍ جلب الورقة «${escapeHtml(sheetName)}»…` });
  try {
    const resp = await fetch(csvUrl, { signal: AbortSignal.timeout(30000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const csvText = await resp.text();
    const ids = [...new Set((csvText.match(/^"?(\d{5,})"?/gm) ?? []).map((m) => m.replace(/"/g, "").trim()))].slice(0, 5000);
    if (!ids.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ لم أجد أي معرّفات في العمود الأول. تأكد من اسم التبويب." }); return; }
    await telegram(env, "sendMessage", { chat_id: chatId, text: `⏳ تم العثور على ${ids.length} معرّف. جارٍ التسجيل…` });
    const result = await storeCall(env, { op: "bulk_import_users", ids }).catch((e) => ({ error: String(e) }));
    await logAdminAction(env, chatId, "importsheet", `${ids.length} ids from ${sheetId}/${sheetName}`);
    if (result?.error) { await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ فشل الاستيراد: ${result.error}` }); return; }
    await telegram(env, "sendMessage", { chat_id: chatId, text: `✅ تم الاستيراد من الورقة: ${result?.imported ?? ids.length} مستخدم جديد${result?.skipped ? ` (تم تخطي ${result.skipped} مسجلين مسبقًا)` : ""}.\nالآن يمكنك استخدام /broadcast وسيصل لجميعهم.` });
  } catch (error) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ فشل جلب الورقة: ${error instanceof Error ? error.message : "unknown"}.\nتأكد أن الورقة عامة (أي شخص لديه الرابط يمكنه الاطلاع).` });
  }
}

// Recovers users who contacted the bot during a maintenance window: every text search was logged
// (history/gamify/recent) before the maintenance early-return, but their ids were never registered.
// Users who only sent /start and nothing else left no trace and cannot be recovered automatically.
async function recoverMissingUsers(env, chatId, ctx) {
  if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ تخزين المستخدمين غير مفعّل." }); return; }
  await telegram(env, "sendMessage", { chat_id: chatId, text: "⏳ جارٍ فحص السجلات لاسترجاع مستخدمي فترة الصيانة…" });
  const candidateIds = new Set();
  const namesById = new Map();
  const addId = (id, name) => {
    const s = String(id ?? "");
    if (/^\d{5,}$/.test(s)) {
      candidateIds.add(s);
      if (name && !namesById.has(s)) namesById.set(s, String(name).slice(0, 60));
    }
  };
  // 1) Persisted per-user search history (every text search was flushed here before the early-return).
  try {
    const history = ((await storeCall(env, { op: "get", key: "history:snapshot" })).value ?? {});
    for (const id of Object.keys(history)) addId(id);
    const freshIds = (await storeCall(env, { op: "historyUserIds" })).ids ?? [];
    for (const id of freshIds) addId(id);
  } catch { /* non-critical */ }
  // 2) Persisted gamify scores (logged for every text search while gamify was on; carries the display name).
  try {
    const gamify = ((await storeCall(env, { op: "get", key: "gamify:scores" })).value ?? {});
    for (const [id, entry] of Object.entries(gamify)) addId(id, entry?.name);
  } catch { /* non-critical */ }
  // 3) In-memory buffers of the current isolate (recent searches, live history, gamify, slow-mode).
  for (const s of recentSearches) addId(s.userId, s.name);
  for (const id of userHistory.keys()) addId(id);
  for (const [id, entry] of gamifyScores) addId(id, entry?.name);
  for (const id of lastUserSearchAt.keys()) addId(id);
  const ids = [...candidateIds].slice(0, 5000);
  if (!ids.length) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "📭 لم أجد أي معرفات مستخدمين في السجلات.\n\n📌 من أرسلوا /start فقط دون أي بحث نصي أثناء الصيانة لا يترك أثرًا في السجلات ولا يمكن استرجاعهم آليًا. من الآن فصاعدًا يتم تسجيل كل مستخدم فور دخوله حتى أثناء الصيانة." });
    return;
  }
  const result = await storeCall(env, { op: "bulk_import_users", ids }).catch((e) => ({ error: String(e) }));
  if (result?.error) { await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ فشل التسجيل في السيستم: ${result.error}` }); return; }
  // Push every recovered id to the sheet in the background (upsert by id, so already-present rows are harmless).
  const now = new Date().toISOString();
  const rows = ids.map((id) => userSheetRow(id, { firstSeen: now, tgName: namesById.get(id) || "" }));
  if (ctx) inBackground(ctx, pushUsers(env, rows).catch((e) => console.error("Recover pushUsers failed", e instanceof Error ? e.message : "unknown")));
  await logAdminAction(env, chatId, "recoverusers", `${ids.length} candidates, imported ${result?.imported ?? 0}`);
  const lines = [
    "♻️ <b>تمت استرجاع مستخدمي فترة الصيانة</b>",
    "",
    `🔍 معرفات وُجدت في السجلات: <b>${ids.length.toLocaleString("en-US")}</b>`,
    `✅ سُجلوا حديثًا في السيستم: <b>${Number(result?.imported ?? 0).toLocaleString("en-US")}</b>`,
    `⏭️ كانوا مسجلين مسبقًا: <b>${Number(result?.skipped ?? 0).toLocaleString("en-US")}</b>`,
    ctx ? "📤 جارٍ رفعهم جميعًا إلى الشيت (تبويب users) في الخلفية." : "📤 تم تجهيزهم للرفع إلى الشيت.",
    "",
    "📌 ملاحظة مهمة: من أرسلوا /start فقط دون أي بحث نصي أثناء الصيانة لا يترك أثرًا في السجلات، فلا يمكن استرجاعهم آليًا. من الآن فصاعدًا يتم تسجيل كل مستخدم فور دخوله حتى أثناء الصيانة، فلن تتكرر المشكلة.",
  ];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
}

// Bulk dictionary add: admin pastes many lines at once (coptic|ipa|meaning|en|fr|de|greek|origin|kind).
async function bulkAddDictionaryWords(env, chatId, rawText) {
  const config = await driveConfig(env);
  if (!config) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ لم يتم ربط Google Sheets؛ استخدم /setdrive أولًا." }); return; }
  const lines = rawText.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
  const rows = [];
  const skipped = [];
  for (let i = 0; i < lines.length; i += 1) {
    const parts = lines[i].split(/\s*\|\s*/u).map((p) => (p === "—" || p === "-" ? "" : p.trim()));
    const [coptic = "", ipa = "", meaning = "", english = "", french = "", german = "", greek = "", origin = "", kind = ""] = parts;
    if (!coptic || !meaning) { skipped.push(i + 1); continue; }
    rows.push([coptic, ipa, meaning, english, french, german, greek, "", "", origin, kind]);
  }
  if (!rows.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ لم أجد أي صف صالح. كل صف يحتاج على الأقل: قبطي | المعنى.${skipped.length ? ` أسطر تالفة: ${skipped.slice(0, 15).join(", ")}` : ""}` }); return; }
  let added = 0;
  let lastError = "";
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    try {
      const result = await callAppsScript(config, { action: "dictionary_append_batch", rows: chunk, by: { id: "813894692" } });
      if (!result.ok) { lastError = String(result.error ?? "unknown"); break; }
      added += chunk.length;
      for (const r of chunk) {
        const record = { id: nextTempId() };
        for (let f = 0; f < DICTIONARY_LOCAL_FIELDS.length; f += 1) {
          const field = DICTIONARY_LOCAL_FIELDS[f];
          if (field) record[field] = r[f] ?? "";
        }
        records.push(record);
      }
    } catch (error) { lastError = error instanceof Error ? error.message : "تعذّر الاتصال بالشيت"; break; }
  }
  await logAdminAction(env, chatId, "bulkadd", `${added} words`);
  await telegram(env, "sendMessage", { chat_id: chatId, text: added
    ? `✅ تمت إضافة ${added} كلمة إلى القاموس والورقة، وأصبحت قابلة للبحث فورًا.${skipped.length ? `\n⚠️ تم تخطي ${skipped.length} سطر (ناقص قبطي أو معنى): ${skipped.slice(0, 15).join(", ")}${skipped.length > 15 ? "…" : ""}` : ""}${lastError ? `\n❌ توقف عند: ${lastError}` : ""}`
    : `❌ فشلت الإضافة: ${lastError || "خطأ غير معروف"}` });
}

// Find users by name/username (no id needed) and offer one-tap reply buttons.
async function findUsers(env, chatId, query) {
  if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ تخزين المستخدمين غير مفعّل." }); return; }
  const q = normalize(query);
  const matches = [];
  let cursor = null;
  for (let page = 0; page < 40; page += 1) {
    const result = await storeCall(env, { op: "userpage", cursor, limit: 200 });
    const list = result?.users ?? [];
    for (const item of list) {
      const rec = item.record ?? {};
      const hay = normalize([rec.name, rec.tgName, rec.username].filter(Boolean).join(" "));
      if (hay.includes(q)) matches.push({ id: item.id, name: rec.name || rec.tgName || "—", username: rec.username ?? "", blocked: rec.blocked === true });
    }
    if (!result?.next) break;
    cursor = result.next;
  }
  if (!matches.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: `🔍 لا توجد نتائج لـ «${escapeHtml(query)}».` }); return; }
  const lines = [`🔍 نتائج البحث عن «${escapeHtml(query)}» (${matches.length}):`, ""];
  matches.slice(0, 20).forEach((m, i) => { lines.push(`${i + 1}. ${escapeHtml(String(m.name).slice(0, 30))}${m.username ? ` (@${escapeHtml(m.username)})` : ""} — <code>${escapeHtml(m.id)}</code>${m.blocked ? " 🚫" : ""}`); });
  const buttons = matches.slice(0, 10).map((m) => [{ text: `↩️ رد: ${String(m.name).slice(0, 18)}`, callback_data: `replyto|${m.id}` }]);
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML", reply_markup: { inline_keyboard: buttons } });
}

// List blocked users with one-tap unban buttons.
async function listBlockedUsers(env, chatId) {
  if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ تخزين المستخدمين غير مفعّل." }); return; }
  const blocked = [];
  let cursor = null;
  for (let page = 0; page < 40; page += 1) {
    const result = await storeCall(env, { op: "userpage", cursor, limit: 200 });
    for (const item of result?.users ?? []) { if (item.record?.blocked === true) blocked.push({ id: item.id, name: item.record.name || item.record.tgName || "—" }); }
    if (!result?.next) break;
    cursor = result.next;
  }
  if (!blocked.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ لا يوجد مستخدمون محظورون حاليًا." }); return; }
  const lines = [`🚫 المستخدمون المحظورون (${blocked.length}):`, "", ...blocked.slice(0, 30).map((b, i) => `${i + 1}. ${escapeHtml(String(b.name).slice(0, 30))} — <code>${escapeHtml(b.id)}</code>`)];
  const buttons = blocked.slice(0, 10).map((b) => [{ text: `✅ فك حظر: ${String(b.name).slice(0, 16)}`, callback_data: `unban|${b.id}` }]);
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML", reply_markup: { inline_keyboard: buttons } });
}

// Export all bot configuration as a JSON backup file.
async function exportConfigBackup(env, chatId) {
  const [flags, bl, wl, wlMode, banMsg, maintMsg, slow, maint, gamify, autoreplies, tpls, searchLimit] = await Promise.all([
    featureFlags(env), blacklistedWords(env), whitelistUsers(env), whitelistModeOn(env), customBanMessage(env),
    customMaintenanceMessage(env), slowModeConfig(env), maintenanceOn(env), gamifyOn(env),
    featureEnabled(env, "autoreply") ? autoReplies(env) : Promise.resolve([]), broadcastTemplates(env), dailySearchLimit(env),
  ]).catch(() => [{}, [], [], false, "", "", { on: false, seconds: 5 }, false, false, [], {}, 0]);
  const cfg = { exportedAt: new Date().toISOString(), featureFlags: flags, blacklist: bl, whitelist: wl, whitelistMode: wlMode, banMsg, maintMsg, slowMode: slow, maintenanceOn: maint, gamifyOn: gamify, autoreplies, templates: tpls, dailySearchLimit: searchLimit, extraAdmins: extraAdminsSync };
  await sendTextFile(env, chatId, "bot-config-backup.json", JSON.stringify(cfg, null, 2), "💾 تم تصدير نسخة احتياطية من إعدادات البوت (JSON).", "application/json");
}

async function featureFlagsText(env) {
  const flags = await featureFlags(env);
  const lines = ["🎚 <b>مفاتيح الميزات</b>", ""];
  for (const [flag, def] of Object.entries(FEATURE_DEFAULTS)) {
    const on = Object.prototype.hasOwnProperty.call(flags, flag) ? flags[flag] === true : def;
    lines.push(`${on ? "🟢" : "🔴"} ${flag}: ${on ? "مفعّلة" : "موقوفة"}`);
  }
  lines.push("", "✏️ الاستخدام: /feature <اسم> on|off");
  return lines.join("\n");
}

// ---- Admin feature: suggestion box review ----
async function sendSuggestionsList(env, chatId) {
  const list = await listSuggestions(env);
  if (!list.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "📭 لا توجد اقتراحات معلّقة." }); return; }
  const rows = list.slice(0, 15).map((s) => [{ text: `✅ موافقة: ${String(s.text).slice(0, 30)}`, callback_data: `ad|sugapp|${s.id}` }, { text: "❌ رفض", callback_data: `ad|sugrej|${s.id}` }]);
  const lines = ["💡 <b>اقتراحات المستخدمين المعلّقة:</b>", ""];
  for (const s of list.slice(0, 15)) lines.push(`• ${escapeHtml(String(s.text).slice(0, 80))} (من ${escapeHtml(s.userId)})`);
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3000), parse_mode: "HTML", reply_markup: { inline_keyboard: rows } });
}
async function sendUserHistoryReport(env, chatId, id) {
  if (!/^\d+$/u.test(id)) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ الاستخدام: /userhistory <user_id>" }); return; }
  const history = await getUserHistory(env, id);
  const lines = [`🕘 <b>آخر عمليات بحث المستخدم</b> <code>${escapeHtml(id)}</code> (${history.length}):`, "", ...history.map((h) => `• ${h.at?.slice(0, 19) ?? ""} — ${escapeHtml(String(h.q ?? "").slice(0, 60))}`)];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n").slice(0, 3500), parse_mode: "HTML" });
}

// ---- Admin feature: delete a word (local candidates -> confirm -> sheet delete + soft local delete) ----
async function beginDeleteWord(env, chatId, userId, word) {
  const result = localDictionaryCandidates(word, 6);
  if (!result.ok || !result.candidates.length) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ لم أجد هذه الكلمة محليًا." }); return; }
  if (result.candidates.length === 1 || result.exactCount === 1) {
    const c = result.candidates[0];
    await setAdminFlow(env, userId, { kind: "delete_pending", row: c.row, coptic: c.values?.[0] ?? word });
    await telegram(env, "sendMessage", {
      chat_id: chatId,
      text: `🗑 تأكيد حذف الصف <b>${c.row}</b>؟\nالكلمة: <b>${escapeHtml(String(c.values?.[0] ?? "").slice(0, 60))}</b>\nالمعنى: ${escapeHtml(String(c.values?.[2] ?? "").slice(0, 80))}\nسيُحذف من Google Sheet ويُخفى محليًا (يُحفظ في سجل التدقيق).`,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "✅ نعم، احذف الصف", callback_data: `ad|delconfirm|${c.row}` }, { text: "❌ إلغاء", callback_data: "ad|delcancel" }]] },
    });
    return;
  }
  const rows = result.candidates.map((c) => [{ text: `${String(c.values?.[0] ?? "—").slice(0, 30)} — صف ${c.row}`, callback_data: `ad|delpick|${c.row}` }]);
  await telegram(env, "sendMessage", { chat_id: chatId, text: "اختر الكلمة المراد حذفها:", reply_markup: { inline_keyboard: rows } });
}
async function confirmDeleteWord(env, callback, row) {
  const chatId = callback.message?.chat?.id;
  const userId = callback.from.id;
  const index = Number(row) - 2;
  const record = records[index];
  if (!record || record._deleted) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ الصف غير موجود أو تم حذفه." }); return; }
  const config = await driveConfig(env);
  if (!config) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ لم يتم ربط Google Sheets." }); return; }
  let result;
  try { result = await callAppsScript(config, { action: "dictionary_delete", row: Number(row), expected_coptic: String(record.coptic ?? ""), by: { id: "813894692" } }); }
  catch (error) { result = { ok: false, error: error instanceof Error ? error.message : "تعذّر الاتصال بالشيت" }; }
  if (!result.ok) {
    const err = String(result.error ?? "");
    if (err.includes("unknown action") || err.includes("audio_base64")) {
      await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ نسخة Apps Script المنشورة قديمة. انشر Code.gs مرة أخرى (New deployment) لدعم حذف الصفوف." });
    } else {
      await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ لم يتم الحذف: ${err}` });
    }
    return;
  }
  // Soft-delete locally (preserves indices for voice lookups); skipped in search candidates.
  record._deleted = true;
  logAudit({ action: "dictionary_delete", userId: String(userId), row: Number(row), deletedRecord: { ...record } });
  await clearAdminFlow(env, userId);
  await telegram(env, "sendMessage", { chat_id: chatId, text: `🗑 تم حذف صف ${row} (${escapeHtml(String(record.coptic ?? "").slice(0, 60))}) من الشيت وأُخفي محليًا.` });
}

async function sendBroadcastStatus(env, chatId) {
  const status = env.USERS ? await storeCall(env, { op: "bcstatus" }) : { running: false };
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: status.running
      ? `📢 <b>الإرسال الجماعي يعمل</b>\n✅ تم الإرسال: ${status.sent}\n📦 الإجمالي: ${status.total}\n❌ فشل: ${status.failed}`
      : "📢 لا يوجد إرسال جماعي يعمل حاليًا.",
    parse_mode: "HTML",
  });
}

// ---- Inline mode: type @bot_username <word> in any chat ----
const INLINE_LIMIT = 20;
const INLINE_CACHE_SECONDS = 300;

function inlineArticle(index, normalizedQuery, fileId, generatedAudioUrl = "") {
  const record = records[index];
  const part = matchedPartIndex(record, normalizedQuery);
  const parts = splitMeaning(record.meaning);
  const meaning = part >= 0 && parts[part] ? parts[part] : parts.join("، ");
  const word = String(record.coptic ?? "").trim() || String(record.english ?? "").trim() || "—";
  const id = part >= 0 ? `${index}.${part}` : String(index);
  const text = formatRecord(record, part, normalizedQuery).slice(0, MAX_MESSAGE_LENGTH);
  if (fileId && text.length <= 1000) {
    // A recorded word is sent as the voice itself without a caption.
    return {
      type: "voice",
      id,
      voice_file_id: fileId,
      title: `🔊 ${word}${meaning ? ` — ${meaning}` : ""}`.slice(0, 100),
      parse_mode: "HTML",
    };
  }
  if (generatedAudioUrl && text.length <= 1000) {
    // No recording: Telegram fetches the same Polly Miguel OGG published on GitHub.
    return {
      type: "audio",
      id,
      audio_url: generatedAudioUrl,
      title: `🔊 ${word}${meaning ? ` — ${meaning}` : ""}`.slice(0, 100),
      parse_mode: "HTML",
    };
  }
  const description = [meaning, String(record.kind ?? "").trim()].filter(Boolean).join(" — ");
  return {
    type: "article",
    id,
    title: word,
    description: description.slice(0, 120),
    input_message_content: { message_text: text, parse_mode: "HTML" },
  };
}

async function recordedVoices(env, indexes) {
  if (!env.USERS) return {};
  const ids = indexes.map((index) => records[index].id).filter((id) => id != null);
  if (!ids.length) return {};
  try {
    return (await storeCall(env, { op: "voiceFiles", ids })).files ?? {};
  } catch (error) {
    console.error("Inline voice lookup failed", error instanceof Error ? error.message : "unknown error");
    return {};
  }
}

async function answerInline(env, inlineQuery) {
  const raw = String(inlineQuery.query ?? "").replace(/[\r\n]+/gu, " ").trim().slice(0, 160);
  const normalizedQuery = normalize(raw);
  const answer = (results, cacheTime) => telegram(env, "answerInlineQuery", {
    inline_query_id: inlineQuery.id,
    results,
    cache_time: cacheTime,
    is_personal: false,
  });
  // Empty query: no list at all, so the bot's placeholder text (set in BotFather) is what the user sees.
  if (!normalizedQuery) {
    await answer([], 3600);
    return;
  }
  await detectScriptKind(env, normalizedQuery);
  const short = Array.from(normalizedQuery).length <= SHORT_QUERY_MAX;
  let indexes = short ? await findPrefixMatches(env, normalizedQuery) : await findMatches(raw, env);
  if (!indexes.length && short) indexes = await findMatches(raw, env);
  indexes = indexes.slice(0, INLINE_LIMIT);
  const voices = await recordedVoices(env, indexes);
  const results = indexes.map((index) => inlineArticle(index, normalizedQuery, voices[records[index].id], audioUrl(env, records[index].id)));
  const response = await answer(results, INLINE_CACHE_SECONDS);
  if (response && response.ok === false && results.some((item) => item.type === "voice" || item.type === "audio")) {
    // A stored recording was rejected by Telegram: answer again with text only.
    await answer(indexes.map((index) => inlineArticle(index, normalizedQuery, null)), INLINE_CACHE_SECONDS);
  }
}

async function serveSpeech(request, ctx, env, index) {
  const record = records[index];
  if (!record?.id) return new Response("Not found", { status: 404 });
  const cache = globalThis.caches?.default;
  const cacheKey = new Request(new URL(request.url).toString(), { method: "GET" });
  const cached = cache ? await cache.match(cacheKey) : undefined;
  if (cached) return cached;
  const audio = await fetchPrebuiltSpeech(env, record);
  if (!audio) return new Response("Speech unavailable", { status: 502 });
  const response = new Response(request.method === "HEAD" ? null : audio, {
    headers: { "content-type": "audio/ogg", "content-length": String(audio.byteLength), "cache-control": "public, max-age=2592000" },
  });
  if (cache && request.method === "GET") await inBackground(ctx, cache.put(cacheKey, response.clone()));
  return response;
}

async function sendBotInfo(env, chatId) {
  const [me, hook] = await Promise.all([
    telegram(env, "getMe", {}),
    telegram(env, "getWebhookInfo", {}),
  ]);
  const info = hook?.result ?? {};
  const allowed = info.allowed_updates ?? [];
  const lines = [
    `🤖 <b>@${escapeHtml(me?.result?.username ?? "?")}</b>`,
    `البحث من المحادثات (inline): ${me?.result?.supports_inline_queries ? "مفعّل ✅" : "غير مفعّل ❌ — من @BotFather أرسل /setinline"}`,
    `الـ webhook يستقبل inline: ${allowed.includes("inline_query") ? "نعم ✅" : "لا ❌"}`,
    `طلبات معلّقة: ${info.pending_update_count ?? 0}`,
    `آخر خطأ في الـ webhook: ${info.last_error_message ? escapeHtml(info.last_error_message) : "لا يوجد"}`,
    "الصوت: Amazon Polly — Miguel [US Spanish] — IPA ✅",
    "",
    "نص البلاس هولدر (التلميح داخل خانة الكتابة) يُضبط من @BotFather ← /setinline ولا يمكن قراءته أو تغييره من الكود.",
  ];
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" });
}

const DICTIONARY_LOCAL_FIELDS = ["coptic", "pronunciation", "meaning", "english", "translation_fr", "translation_de", "greek", null, null, "origin", "kind"];
const DICTIONARY_LOCAL_HEADERS = ["coptic", "ipa", "meaning", "english", "french", "german", "greek", "unused_h", "unused_i", "origin", "kind"];
// levenshtein lives in new-features.js (banded + early exit) and is
// imported above; localDictionaryCandidates uses it for fuzzy matches.

// Local, in-memory candidate search (instant). Returns up to ~8 candidates ranked:
// exact match first, then partial (contains/contained), then fuzzy (bounded Levenshtein).
// Each candidate: { row, matched_column, headers, values, score, matchType }.
export function localDictionaryCandidates(word, limit = 8) {
  const wanted = normalize(word);
  if (!wanted) return { ok: false, error: "word is required", candidates: [] };
  const exact = [];
  const partial = [];
  const fuzzy = [];
  const fuzzyMax = wanted.length <= 4 ? 1 : wanted.length <= 8 ? 2 : 3;
  const seenRows = new Set();
  const pushCandidate = (bucket, index, column, values, matchType, score) => {
    const row = index + 2;
    if (seenRows.has(row)) return;
    seenRows.add(row);
    bucket.push({ row, matched_column: column, headers: DICTIONARY_LOCAL_HEADERS, values, matchType, score });
  };
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record._deleted) continue;
    const values = DICTIONARY_LOCAL_FIELDS.map((field) => (field ? String(record?.[field] ?? "") : ""));
    for (let column = 0; column < values.length; column += 1) {
      const cell = normalize(values[column]);
      if (!cell) continue;
      if (cell === wanted) { pushCandidate(exact, index, column, values, "exact", 0); break; }
      if (cell.includes(wanted) || wanted.includes(cell)) {
        const score = Math.abs(cell.length - wanted.length);
        pushCandidate(partial, index, column, values, "partial", score);
      } else {
        const dist = levenshtein(cell, wanted, fuzzyMax);
        if (dist !== Infinity) pushCandidate(fuzzy, index, column, values, "fuzzy", dist);
      }
    }
    if (exact.length >= limit) break;
  }
  partial.sort((a, b) => a.score - b.score);
  fuzzy.sort((a, b) => a.score - b.score);
  const candidates = [...exact, ...partial, ...fuzzy].slice(0, limit);
  return { ok: candidates.length > 0, candidates, exactCount: exact.length };
}

// Backward-compatible single-result lookup: returns the best candidate as the old shape.
function localDictionaryLookup(word) {
  const result = localDictionaryCandidates(word, 1);
  const best = result.candidates?.[0];
  if (!best) return { ok: false, error: result.error ?? "word not found" };
  return { ok: true, sheet: "dictionary", ...best };
}

// Local-first: search the in-memory records instantly. Only hit the Apps Script sheet
// when nothing is found locally (fallback). Returns { ok, source, candidates, ...best }.
async function dictionaryGetFromSheet(env, word) {
  const local = localDictionaryCandidates(word, 8);
  if (local.ok) return { ok: true, source: "local", candidates: local.candidates, exactCount: local.exactCount, ...local.candidates[0] };
  const config = await driveConfig(env);
  if (!config) return { ok: false, source: "local", candidates: [], error: "word not found" };
  try {
    const result = await callAppsScript(config, { action: "dictionary_get", word, by: { id: "813894692" } });
    if (result.ok) return { ok: true, source: "sheet", candidates: [result], exactCount: 1, ...result };
    return { ok: false, source: "sheet", candidates: [], error: result.error ?? "word not found" };
  } catch (error) {
    return { ok: false, source: "sheet", candidates: [], error: error instanceof Error ? error.message : "تعذّر الاتصال بالشيت" };
  }
}
function dictionaryFieldName(headers, index) {
  return String(headers?.[index] || `العمود ${String.fromCharCode(65 + index)}`).trim();
}
function dictionaryEditMarkup(row, headers) {
  const buttons = (headers ?? []).map((header, index) => ({ text: `✏️ ${String.fromCharCode(65 + index)}: ${String(header || "بدون عنوان").slice(0, 22)}`, callback_data: `ad|dictfield|${row}|${index}` }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  rows.push([{ text: "⬅️ قسم تعديل القاموس", callback_data: "ad|page|dictionary" }]);
  return { inline_keyboard: rows };
}
// Opens the edit UI for a specific dictionary row (used after picking a suggestion).
async function openDictionaryEditByRow(env, chatId, userId, row, matchedColumn = null) {
  const index = Number(row) - 2;
  const record = records[index];
  if (!record) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ لم أجد هذا الصف محليًا؛ ابحث عن الكلمة مرة أخرى." }); return; }
  const values = DICTIONARY_LOCAL_FIELDS.map((field) => (field ? String(record?.[field] ?? "") : ""));
  const headers = DICTIONARY_LOCAL_HEADERS;
  await setAdminFlow(env, userId, { kind: "dict_value", row: Number(row), expectedCoptic: values[0] ?? "", values, headers, col: null });
  const matched = Number.isInteger(matchedColumn) ? `\n🔎 تطابقت مع: <b>${escapeHtml(dictionaryFieldName(headers, matchedColumn))}</b>` : "";
  const lines = [`📄 <b>الورقة: dictionary</b>\n🔢 <b>رقم الصف: ${row}</b>${matched}`, "اختر أي عمود لتعديله. التعديل يُحفظ فورًا في نفس الصف:", ""];
  for (let i = 0; i < headers.length; i += 1) lines.push(`<b>${String.fromCharCode(65 + i)} — ${escapeHtml(dictionaryFieldName(headers, i))}:</b> ${escapeHtml(values[i] ?? "")}`);
  await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_markup: dictionaryEditMarkup(Number(row), headers) });
}

// Inline keyboard shown when several candidates match the admin's search word.
function dictionaryCandidatesMarkup(candidates, word) {
  const rows = [];
  for (const candidate of candidates) {
    const coptic = String(candidate.values?.[0] ?? "—").replaceAll("`", "").trim().slice(0, 32);
    const meaning = String(candidate.values?.[2] ?? "").replace(/\s+/gu, " ").trim().slice(0, 28);
    rows.push([{ text: `${coptic}${meaning ? ` — ${meaning}` : ""}`, callback_data: `ad|dictpick|${candidate.row}|${candidate.matched_column ?? -1}` }]);
  }
  rows.push([{ text: "➕ إضافة كلمة جديدة", callback_data: "ad|dictnew" }]);
  rows.push([{ text: "⬅️ قسم تعديل القاموس", callback_data: "ad|page|dictionary" }]);
  return { inline_keyboard: rows };
}

async function beginDictionaryEdit(env, chatId, userId, word) {
  const result = await dictionaryGetFromSheet(env, word);
  if (!result.ok) {
    await telegram(env, "sendMessage", {
      chat_id: chatId,
      text: `❌ ${result.error || "لم أجد الكلمة في ورقة dictionary."}\nيمكنك إضافتها ككلمة جديدة بالزر أدناه.`,
      reply_markup: { inline_keyboard: [[{ text: "➕ إضافة كلمة جديدة", callback_data: "ad|dictnew" }], [{ text: "⬅️ قسم تعديل القاموس", callback_data: "ad|page|dictionary" }]] },
    });
    return;
  }
  const candidates = result.candidates ?? [];
  // Single exact match (or a single sheet result): open the edit UI directly — instant, no round trip.
  if (candidates.length === 1 || result.exactCount === 1) {
    const best = candidates[0];
    const headers = best.headers ?? [];
    await setAdminFlow(env, userId, { kind: "dict_value", row: best.row, expectedCoptic: best.values?.[0] ?? word, values: best.values ?? [], headers, col: null });
    const matched = Number.isInteger(best.matched_column) ? `\n🔎 تطابقت مع: <b>${escapeHtml(dictionaryFieldName(headers, best.matched_column))}</b>` : "";
    const lines = [`📄 <b>الورقة: dictionary</b>\n🔢 <b>رقم الصف: ${best.row}</b>${matched}`, "اختر أي عمود لتعديله. التعديل يُحفظ فورًا في نفس الصف:", ""];
    for (let i = 0; i < headers.length; i += 1) lines.push(`<b>${String.fromCharCode(65 + i)} — ${escapeHtml(dictionaryFieldName(headers, i))}:</b> ${escapeHtml(best.values?.[i] ?? "")}`);
    await telegram(env, "sendMessage", { chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", reply_markup: dictionaryEditMarkup(best.row, headers) });
    return;
  }
  // Several candidates: let the admin pick the right row (with an "add new" escape hatch).
  await telegram(env, "sendMessage", {
    chat_id: chatId,
    text: `🔎 وجدت <b>${candidates.length}</b> مرشحًا محتملاً لكلمة «${escapeHtml(String(word).slice(0, 60))}».\nاختر الصف المطلوب لتعديله، أو أضف كلمة جديدة:`,
    parse_mode: "HTML",
    reply_markup: dictionaryCandidatesMarkup(candidates, word),
  });
}
async function chooseDictionaryField(env, callback) {
  const userId = callback.from.id;
  const user = await getUser(env, userId);
  const flow = user?.adminFlow;
  const row = Number(callback.data.split("|")[2]);
  const col = Number(callback.data.split("|")[3]);
  const isNew = flow?.kind === "dict_new";
  if (!flow || (flow.kind !== "dict_value" && !isNew) || (isNew ? flow.row !== 0 : flow.row !== row) || !Number.isInteger(col) || col < 0 || col >= flow.headers.length) {
    await telegram(env, "sendMessage", { chat_id: callback.message.chat.id, text: "انتهت جلسة التعديل. ابدأ من /admin ثم تعديل القاموس مرة أخرى." });
    return;
  }
  await setAdminFlow(env, userId, { ...flow, col });
  await telegram(env, "sendMessage", { chat_id: callback.message.chat.id, text: `✏️ أرسل القيمة الجديدة للحقل «${dictionaryFieldName(flow.headers, col)}».\nأرسل - لمسح محتوى الخلية.` });
}
async function updateDictionaryField(env, message, userId, flow, text) {
  const values = [...(flow.values ?? [])];
  while (values.length < flow.headers.length) values.push("");
  values[flow.col] = text === "-" ? "" : text;
  const config = await driveConfig(env);
  if (!config) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ لم يتم ربط Google Sheets." }); return; }
  let result;
  try { result = await callAppsScript(config, { action: "dictionary_update", row: flow.row, expected_coptic: flow.expectedCoptic, values, by: { id: "813894692" } }); }
  catch (error) { result = { ok: false, error: error instanceof Error ? error.message : "تعذّر الاتصال بالشيت" }; }
  if (!result.ok) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `❌ لم يتم الحفظ: ${result.error || "خطأ غير معروف"}\nجلسة نفس الكلمة ما زالت مفتوحة.` }); return; }
  const index = records.findIndex((record) => normalize(record.coptic) === normalize(flow.expectedCoptic));
  const localField = DICTIONARY_LOCAL_FIELDS[flow.col];
  const oldValue = index >= 0 && localField ? String(records[index]?.[localField] ?? "") : "";
  if (index >= 0 && localField) records[index][localField] = values[flow.col];
  logAudit({ action: "dictionary_update", userId: String(userId), row: flow.row, coptic: flow.expectedCoptic, column: dictionaryFieldName(flow.headers, flow.col), old: oldValue, new: values[flow.col] });
  await setAdminFlow(env, userId, { ...flow, values: result.values ?? values, col: null });
  await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم تعديل «${dictionaryFieldName(flow.headers, flow.col)}» في صف dictionary رقم ${flow.row} فورًا.\nجلسة نفس الكلمة ما زالت مفتوحة؛ اضغط زر عمود آخر من رسالة الصف لتكمل التعديل.` });
}

// ---- New-word (append) flow: 11 empty columns, written locally, then appended to the sheet ----
function dictionaryNewMarkup(headers) {
  const buttons = (headers ?? []).map((header, index) => ({ text: `✏️ ${String.fromCharCode(65 + index)}: ${String(header || "بدون عنوان").slice(0, 22)}`, callback_data: `ad|dictfield|0|${index}` }));
  const rows = [];
  for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  rows.push([{ text: "💾 حفظ وإضافة الصف", callback_data: "ad|dictsave" }, { text: "❌ إلغاء", callback_data: "ad|dictcancel" }]);
  return { inline_keyboard: rows };
}
function dictionaryNewText(values, headers) {
  const lines = ["➕ <b>إضافة كلمة جديدة إلى القاموس</b>", "اضغط أي عمود لكتابة قيمته، ثم «حفظ وإضافة الصف» في النهاية:", ""];
  for (let i = 0; i < headers.length; i += 1) lines.push(`<b>${String.fromCharCode(65 + i)} — ${escapeHtml(dictionaryFieldName(headers, i))}:</b> ${escapeHtml(values?.[i] ?? "")}`);
  return lines.join("\n");
}
async function beginDictionaryNew(env, chatId, userId) {
  const headers = DICTIONARY_LOCAL_HEADERS;
  const values = new Array(headers.length).fill("");
  await setAdminFlow(env, userId, { kind: "dict_new", row: 0, values, headers, col: null });
  await telegram(env, "sendMessage", { chat_id: chatId, text: dictionaryNewText(values, headers), parse_mode: "HTML", reply_markup: dictionaryNewMarkup(headers) });
}
// Writes one column of the in-progress new row locally (no sheet call until final save).
async function updateDictionaryNewField(env, message, userId, flow, text) {
  const values = [...(flow.values ?? [])];
  while (values.length < flow.headers.length) values.push("");
  values[flow.col] = text === "-" ? "" : text;
  await setAdminFlow(env, userId, { ...flow, values, col: null });
  await telegram(env, "sendMessage", {
    chat_id: message.chat.id,
    text: `✅ تم تعيين «${dictionaryFieldName(flow.headers, flow.col)}» محليًا.\n${dictionaryNewText(values, flow.headers)}`,
    parse_mode: "HTML",
    reply_markup: dictionaryNewMarkup(flow.headers),
  });
}
// Local id for freshly appended rows: a large number that never collides with existing permanent ids.
let tempIdCounter = 1000000;
function nextTempId() { tempIdCounter += 1; return tempIdCounter; }
async function saveDictionaryNew(env, callback) {
  const userId = callback.from.id;
  const chatId = callback.message?.chat?.id;
  const user = await getUser(env, userId);
  const flow = user?.adminFlow;
  if (!flow || flow.kind !== "dict_new") { await telegram(env, "sendMessage", { chat_id: chatId, text: "انتهت جلسة الإضافة. ابدأ من /admin ثم «إضافة كلمة جديدة»." }); return; }
  const values = [...(flow.values ?? [])];
  while (values.length < flow.headers.length) values.push("");
  if (!String(values[0] ?? "").trim()) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ العمود A (الكلمة القبطية) مطلوب قبل الحفظ. اضغط عمود A وأدخل الكلمة." }); return; }
  if (!String(values[2] ?? "").trim()) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ العمود C (المعنى) مطلوب قبل الحفظ. اضغط عمود C وأدخل المعنى." }); return; }
  const config = await driveConfig(env);
  if (!config) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ لم يتم ربط Google Sheets؛ لا يمكن إضافة الصف." }); return; }
  let result;
  try { result = await callAppsScript(config, { action: "dictionary_append", values, by: { id: "813894692" } }); }
  catch (error) { result = { ok: false, error: error instanceof Error ? error.message : "تعذّر الاتصال بالشيت" }; }
  if (!result.ok) {
    const err = String(result.error ?? "");
    // Old deployed Apps Script falls through to upload_() and reports "audio_base64 is missing";
    // the fixed Code.gs reports "unknown action". Both mean: redeploy is required.
    if (err.includes("audio_base64") || err.includes("unknown action")) {
      await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ لم تتم الإضافة: نسخة Apps Script المنشورة قديمة. يرجى فتح Google Apps Script ونشر (Deploy) ملف Code.gs مرة أخرى (New deployment) لإضافة دعم إضافة الكلمات." });
    } else {
      await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ لم تتم الإضافة: ${err || "خطأ غير معروف"}` });
    }
    return;
  }
  // Add the new record to the in-memory array so it is immediately searchable.
  const record = { id: nextTempId() };
  for (let i = 0; i < DICTIONARY_LOCAL_FIELDS.length; i += 1) {
    const field = DICTIONARY_LOCAL_FIELDS[i];
    if (field) record[field] = result.values?.[i] ?? values[i] ?? "";
  }
  records.push(record);
  logAudit({ action: "dictionary_append", userId: String(userId), row: result.row, coptic: values[0], values });
  await clearAdminFlow(env, userId);
  await telegram(env, "sendMessage", { chat_id: chatId, text: `✅ تمت إضافة الصف رقم <b>${result.row}</b> إلى ورقة dictionary.\nالكلمة: <b>${escapeHtml(String(values[0]).slice(0, 80))}</b>\nأصبحت قابلة للبحث فورًا.`, parse_mode: "HTML" });
}
function adminMenuMarkup(page = "home") {
  const back = [{ text: "⬅️ الرئيسية", callback_data: "ad|page|home" }];
  if (page === "home") return { inline_keyboard: [
    [{ text: "⭐ الأوامر الأساسية", callback_data: "ad|cmdcat|main" }, { text: "📊 الإحصاءات والتقارير", callback_data: "ad|cmdcat|stats" }],
    [{ text: "🎙 الأصوات", callback_data: "ad|cmdcat|voices" }, { text: "☁️ Drive والمزامنة", callback_data: "ad|cmdcat|drive" }],
    [{ text: "👥 المستخدمون", callback_data: "ad|cmdcat|users" }, { text: "📖 القاموس", callback_data: "ad|cmdcat|dict" }],
    [{ text: "📢 البث والإرسال", callback_data: "ad|cmdcat|broadcast" }, { text: "⚙️ أدوات النظام", callback_data: "ad|cmdcat|system" }],
    [{ text: "🔧 أدوات متقدمة", callback_data: "ad|cmdcat|advanced" }, { text: "🎓 التعلم والاختبارات", callback_data: "ad|cmdcat|learn" }],
    [{ text: "💬 الدعم والتواصل", callback_data: "ad|cmdcat|support" }, { text: "🔐 الأمان والصلاحيات", callback_data: "ad|cmdcat|security" }],
    [{ text: "🎛 القوائم والبوت", callback_data: "ad|cmdcat|menus" }],
    [{ text: "📊 الإحصاءات", callback_data: "ad|page|stats" }, { text: "🎙 الأصوات", callback_data: "ad|page|voices" }],
    [{ text: "☁️ Drive وSheets", callback_data: "ad|page|drive" }, { text: "👥 المستخدمون", callback_data: "ad|page|users" }],
    [{ text: "📖 تعديل القاموس", callback_data: "ad|page|dictionary" }, { text: "⚙️ أدوات النظام", callback_data: "ad|page|tools" }],
    [{ text: "🔧 أدوات متقدمة", callback_data: "ad|page|advanced" }, { text: "🎚 مفاتيح الميزات", callback_data: "ad|features" }],
    [{ text: "⬆️ مزامنة الأصوات", callback_data: "ad|syncvoices" }, { text: "👥 مزامنة المستخدمين", callback_data: "ad|syncusers" }],
    [{ text: "📢 حالة الإرسال", callback_data: "ad|bcstatus" }, { text: "🧹 مسح جلسة", callback_data: "ad|clearflow" }],
  ] };
  if (page === "advanced") return { inline_keyboard: [
    [{ text: "🔍 سلامة القاموس", callback_data: "ad|integrity" }, { text: "🏆 الأكثر نشاطًا", callback_data: "ad|topusers" }],
    [{ text: "🕐 توزيع الساعات", callback_data: "ad|hourly" }, { text: "🔴 بحث مباشر", callback_data: "ad|livesearch" }],
    [{ text: "🔇 بدون نطق", callback_data: "ad|nopronounce" }, { text: "🔊 بدون صوت", callback_data: "ad|noaudio" }],
    [{ text: "📭 خلايا فاضية", callback_data: "ad|findempty" }, { text: "📋 سجل إجراءات الأدمن", callback_data: "ad|adminaudit" }],
    [{ text: "🧪 إرسال تجريبي", callback_data: "ad|testbroadcast" }, { text: "🧹 مسح الكاش", callback_data: "ad|clearcache" }],
    [{ text: "⏸️ إيقاف البث", callback_data: "ad|bcpause" }, { text: "▶️ استئناف البث", callback_data: "ad|bcresume" }],
    [{ text: "📥 تصدير سجل البحث", callback_data: "ad|exportsearch" }, { text: "🔄 تصفير الإحصاءات", callback_data: "ad|resetstats" }],
    back,
  ] };
  if (page === "stats") return { inline_keyboard: [
    [{ text: "🔄 تحديث الإحصاءات", callback_data: "ad|page|stats" }], back,
  ] };
  if (page === "voices") return { inline_keyboard: [
    [{ text: "🎙 تسجيل التالي", callback_data: "ad|record" }, { text: "🎯 اختيار كلمة", callback_data: "ad|recordchoose" }],
    [{ text: "⏹ إيقاف التسجيل", callback_data: "ad|recordstop" }, { text: "⬆️ مزامنة الأصوات", callback_data: "ad|syncvoices" }],
    [{ text: "🗑 حذف تسجيل واحد", callback_data: "ad|deleteone" }, { text: "🗑 حذف مجموعة", callback_data: "ad|deletemany" }],
    [{ text: "⚠️ حذف كل التسجيلات", callback_data: "ad|deleteall" }], back,
  ] };
  if (page === "drive") return { inline_keyboard: [
    [{ text: "📡 فحص Drive الآن", callback_data: "ad|drive" }, { text: "⬆️ مزامنة الأصوات", callback_data: "ad|syncvoices" }],
    [{ text: "🔗 تغيير رابط Apps Script", callback_data: "ad|setdrive" }, { text: "🧹 إعادة ضبط الرابط", callback_data: "ad|resetdrive" }],
    [{ text: "📦 إعداد مجموعة الأرشيف", callback_data: "ad|setarchive" }], back,
  ] };
  if (page === "users") return { inline_keyboard: [
    [{ text: "👥 مزامنة المستخدمين", callback_data: "ad|syncusers" }, { text: "📢 إرسال جماعي", callback_data: "ad|broadcast" }],
    [{ text: "📢 حالة الإرسال", callback_data: "ad|bcstatus" }, { text: "📈 تقرير الاستخدام", callback_data: "ad|usage" }],
    [{ text: "🔄 تحديث المستخدمين", callback_data: "ad|page|users" }], back,
  ] };
  if (page === "dictionary") return { inline_keyboard: [
    [{ text: "✏️ تعديل كلمة / صف كامل", callback_data: "ad|dictedit" }],
    [{ text: "➕ إضافة كلمة جديدة", callback_data: "ad|dictnew" }, { text: "🗑 حذف كلمة", callback_data: "ad|deleteword" }],
    [{ text: "📊 إحصائيات القاموس", callback_data: "ad|dictstats" }, { text: "🔁 كلمات مكررة", callback_data: "ad|duplicates" }],
    [{ text: "📋 سجل تدقيق التعديلات", callback_data: "ad|auditlog" }],
    [{ text: "🔄 فتح قسم آخر", callback_data: "ad|page|home" }],
  ] };
  return { inline_keyboard: [
    [{ text: "🤖 معلومات البوت", callback_data: "ad|botinfo" }, { text: "📈 تقرير الاستخدام", callback_data: "ad|usage" }],
    [{ text: "📊 تحليلات البحث", callback_data: "ad|analytics" }, { text: "📋 سجل التدقيق", callback_data: "ad|auditlog" }],
    [{ text: "👥 المستخدمون", callback_data: "ad|users" }, { text: "💡 اقتراحات الكلمات", callback_data: "ad|suggestions" }],
    [{ text: "⚠️ سجل الأخطاء", callback_data: "ad|errors" }, { text: "🔧 وضع الصيانة", callback_data: "ad|maintoggle" }],
    [{ text: "♻️ استرجاع مستخدمي الصيانة", callback_data: "ad|recover" }],
    [{ text: "📥 إضافة دفعة كلمات", callback_data: "ad|bulkadd" }, { text: "🚫 المحظورون", callback_data: "ad|blocked" }],
    [{ text: "📦 تصدير القاموس JSON", callback_data: "ad|exportdict" }, { text: "👥 تصدير المستخدمين CSV", callback_data: "ad|exportusers" }],
    [{ text: "💾 نسخة احتياطية", callback_data: "ad|backup" }, { text: "🔄 تحديث الأوامر", callback_data: "ad|commands" }],
    [{ text: "📢 حالة الإرسال", callback_data: "ad|bcstatus" }, { text: "🧹 مسح الجلسة", callback_data: "ad|clearflow" }],
    [{ text: "☀️ كلمة اليوم", callback_data: "ad|wod" }, { text: "🤖 ردود تلقائية", callback_data: "ad|autoreply" }],
    [{ text: "⏳ حد بحث يومي", callback_data: "ad|searchlimit" }, { text: "🚨 تنبيه استخدام", callback_data: "ad|usagealert" }],
    [{ text: "🧷 قوالب الإرسال", callback_data: "ad|tplsave" }, { text: "🔕 خيار الخروج من البث", callback_data: "ad|optout" }],
    [{ text: "🧹 حذف الخاملين", callback_data: "ad|purge" }, { text: "🔄 تصفير مستخدم", callback_data: "ad|resetuser" }],
    [{ text: "📌 أدوات التثبيت", callback_data: "ad|pinmenu" }, { text: "❤️ فحص الصحة", callback_data: "ad|health" }],
    [{ text: "📝 ملاحظاتي", callback_data: "ad|mynotes" }, { text: "⏱ مدة التشغيل", callback_data: "ad|uptime" }], back,
  ] };
}
async function adminDashboardText(env, page = "home") {
  const stats = env.USERS ? await storeCall(env, { op: "adminStats" }) : { users: 0, voices: 0, pendingUploads: 0 };
  const config = await driveConfig(env);
  const drive = config ? "✅ مرتبط" : "❌ غير مرتبط";
  const common = [
    `📚 كلمات القاموس: <b>${records.length.toLocaleString("en-US")}</b>`,
    `👥 المستخدمون المسجلون: <b>${Number(stats.users ?? 0).toLocaleString("en-US")}</b>`,
    `🚫 حالات الحظر المكتشفة: <b>${Number(stats.blocked ?? 0).toLocaleString("en-US")}</b>`,
    `🎙 التسجيلات المحفوظة: <b>${Number(stats.voices ?? 0).toLocaleString("en-US")}</b>`,
    `⏳ تنتظر الرفع: <b>${Number(stats.pendingUploads ?? 0).toLocaleString("en-US")}</b>`,
    `☁️ Drive / Sheets: <b>${drive}</b>`,
  ];
  const titles = { home: "🛠 لوحة تحكم الأدمن", stats: "📊 إحصاءات القاموس والبوت", voices: "🎙 إدارة الأصوات", drive: "☁️ إدارة Google Drive وSheets", users: "👥 إدارة المستخدمين", dictionary: "📖 تعديل القاموس", tools: "⚙️ أدوات النظام" };
  const extras = {
    home: ["اختر القسم المطلوب؛ جميع وظائف الأدمن موجودة هنا."],
    stats: ["✅ البيانات تُقرأ مباشرة من التخزين الحالي."],
    voices: ["التسجيل الجديد يبقى مرتبطًا بمعرّف الكلمة، ثم يُرفع ويُزامن مع Drive وupload."],
    drive: [config ? "الرابط مضبوط ويمكن فحص المصالحة أو تغييره." : "لم يتم ضبط رابط Apps Script بعد."],
    users: ["المستخدمون الجدد والقدامى يمرون من نفس مسار المزامنة."],
    dictionary: ["تحكم كامل في خلايا صف الكلمة، مع تحقق من رقم الصف والكلمة قبل الحفظ."],
    tools: ["أدوات صيانة وتشخيص وإدارة البطاقات والأرشيف."],
  };
  return [`<b>${titles[page] ?? titles.home}</b>`, "", ...common, "", ...(extras[page] ?? extras.home)].join("\n");
}
// ---------------------------------------------------------------------------
// القائمة الكاملة للأوامر في /admin
// ADMIN_COMMANDS وحدها لا تشمل كل ما يفهمه البوت عند الكتابة: أوامر أدمن
// كثيرة (مثل /broadcast و/errors و/importlearn) وأوامر مستخدمين (مثل
// /quiz و/fav) تُنفَّذ من الـ dispatcher لكنها ليست في القائمة. القائمة
// الكاملة هنا هي اتحاد القائمتين، بلا تكرار، وكل سطر فيها أمر يعمل فعلًا
// عند كتابته. لو أُضيف أمر جديد للبوت ولم يظهر هنا، أضف سطره إلى
// EXTRA_BOT_COMMANDS أدناه (أو إلى ADMIN_COMMANDS فيُضم تلقائيًا).
const EXTRA_BOT_COMMANDS = [
  // أوامر أدمن إضافية: منفَّذة في الـ dispatcher وليست في ADMIN_COMMANDS.
  { command: "analytics", description: "تحليلات البحث وأكثر الكلمات بحثًا" },
  { command: "apikey", description: "إدارة مفتاح API" },
  { command: "app", description: "تطبيق التعلم (Web App)" },
  { command: "auditlog", description: "سجل تدقيق تعديلات القاموس" },
  { command: "autoreply", description: "ردود تلقائية" },
  { command: "backup", description: "نسخة احتياطية من القاموس" },
  { command: "ban", description: "حظر مستخدم" },
  { command: "bccancel", description: "إلغاء البث الجاري" },
  { command: "bcpause", description: "إيقاف البث مؤقتًا" },
  { command: "bcresume", description: "استئناف البث" },
  { command: "bcspeed", description: "تأخير الإرسال الجماعي بين كل مستخدم" },
  { command: "blockedusers", description: "قائمة المحظورين" },
  { command: "botinfo", description: "معلومات البوت" },
  { command: "broadcast", description: "إرسال جماعي للمستخدمين" },
  { command: "bulkadd", description: "إضافة عدة كلمات للقاموس دفعة واحدة" },
  { command: "bulkedit", description: "تعديل عدة كلمات دفعة واحدة" },
  { command: "cancel", description: "إلغاء العملية الجارية" },
  { command: "configexport", description: "نسخة احتياطية للإعدادات JSON" },
  { command: "dashboard", description: "لوحة تحكم الأدمن" },
  { command: "deleteword", description: "حذف كلمة من القاموس" },
  { command: "dictstats", description: "إحصائيات القاموس" },
  { command: "drive", description: "حالة ربط Drive" },
  { command: "duplicates", description: "كلمات مكررة" },
  { command: "editwelcome", description: "تعديل رسالة الترحيب" },
  { command: "errors", description: "سجل الأخطاء" },
  { command: "export", description: "تصدير القاموس كملف JSON" },
  { command: "exportanki", description: "تصدير المفضلة لبطاقات Anki" },
  { command: "exportsearch", description: "تصدير سجل البحث" },
  { command: "findempty", description: "خلايا فاضية في القاموس" },
  { command: "gamify", description: "إعدادات النقاط والمكافآت" },
  { command: "healthcheck", description: "فحص شامل لصحة البوت" },
  { command: "importlearn", description: "استيراد دروس التعلم من الشيت" },
  { command: "importsheet", description: "استيراد المعرّفات من ورقة Google" },
  { command: "importusers", description: "استيراد قائمة معرّفات مستخدمين" },
  { command: "liveusers", description: "المستخدمون النشطون حاليًا" },
  { command: "maintenance", description: "وضع الصيانة" },
  { command: "motd", description: "رسالة اليوم" },
  { command: "nopronounce", description: "كلمات بدون نطق" },
  { command: "optout", description: "إحصاء خيار الخروج من البث" },
  { command: "optoutstats", description: "تفاصيل إحصاءات الخروج من البث" },
  { command: "pin", description: "تثبيت رسالة" },
  { command: "poll", description: "إنشاء استبيان وإرساله للمستخدمين" },
  { command: "pollclose", description: "قفل الاستبيان الحالي" },
  { command: "pollresults", description: "نتائج الاستبيان لحظيًا" },
  { command: "pinhere", description: "تثبيت الرسالة المردود عليها" },
  { command: "purge", description: "حذف المستخدمين الخاملين" },
  { command: "ratelimit", description: "حد معدل الطلبات" },
  { command: "record", description: "تسجيل نطق كلمة جديدة" },
  { command: "record_choose", description: "اختيار كلمة للتسجيل" },
  { command: "record_select", description: "اختيار كلمة للتسجيل" },
  { command: "record_stop", description: "إيقاف التسجيل" },
  { command: "record_voice", description: "بدء تسجيل صوتي" },
  { command: "recover", description: "استرجاع مستخدمي الصيانة" },
  { command: "recoverusers", description: "استرجاع مستخدمي فترة الصيانة" },
  { command: "reply", description: "الرد على رسالة تواصل" },
  { command: "resetstats", description: "تصفير الإحصاءات" },
  { command: "resetuser", description: "تصفير مستخدم" },
  { command: "resetwarns", description: "تصفير تحذيرات مستخدم" },
  { command: "resetwelcome", description: "إعادة نص الترحيب إلى الأصلي" },
  { command: "resync", description: "إعادة المزامنة" },
  { command: "rules", description: "قواعد البوت" },
  { command: "searchcount", description: "عدد مرات البحث عن كلمة" },
  { command: "searchlimit", description: "حد البحث اليومي" },
  { command: "setarchive", description: "ضبط مجموعة الأرشيف" },
  { command: "setbanmsg", description: "رسالة الحظر" },
  { command: "setbotabout", description: "ضبط وصف البوت" },
  { command: "setbotdescription", description: "ضبط وصف البوت الطويل" },
  { command: "setbotname", description: "ضبط اسم البوت" },
  { command: "setcommands", description: "تحديث قائمة الأوامر في تيليجرام" },
  { command: "setdrive", description: "ضبط رابط Apps Script" },
  { command: "setmaintmsg", description: "رسالة الصيانة" },
  { command: "setmenubutton", description: "ضبط زر قائمة البوت" },
  { command: "setwodtest", description: "تجربة إرسال كلمة اليوم" },
  { command: "showbutton", description: "إظهار زر أو أمر مخفي" },
  { command: "startbroadcast", description: "بدء إرسال جماعي" },
  { command: "stopbroadcast", description: "إيقاف الإرسال الجماعي" },
  { command: "suggest", description: "اقتراح كلمة جديدة" },
  { command: "suggestions", description: "اقتراحات الكلمات" },
  { command: "syncall", description: "مزامنة جميع المستخدمين للشيت" },
  { command: "synccancel", description: "إلغاء المزامنة الجارية" },
  { command: "syncdrive", description: "مزامنة الأصوات مع Drive" },
  { command: "syncreset", description: "تصفير مؤشر المزامنة" },
  { command: "syncusers", description: "مزامنة المستخدمين مع الشيت" },
  { command: "tempban", description: "حظر مؤقت" },
  { command: "testbroadcast", description: "إرسال تجريبي" },
  { command: "tplsave", description: "حفظ قالب بث" },
  { command: "tplsend", description: "إرسال قالب بث" },
  { command: "unban", description: "فك حظر مستخدم" },
  { command: "unpin", description: "فك كل الرسائل المثبتة" },
  { command: "uploadaudio", description: "رفع ملف صوتي" },
  { command: "usage", description: "تقرير استخدام البوت اليومي" },
  { command: "usagealert", description: "تنبيه استخدام" },
  { command: "userfind", description: "البحث عن مستخدم بالاسم" },
  { command: "userhistory", description: "سجل بحث مستخدم" },
  { command: "userinfo", description: "معلومات مستخدم" },
  { command: "users", description: "قائمة المستخدمين" },
  { command: "voice_delete", description: "حذف تسجيل صوتي" },
  { command: "voice_delete_all", description: "حذف كل التسجيلات الصوتية" },
  { command: "voice_delete_many", description: "حذف مجموعة تسجيلات صوتية" },
  { command: "voiceoff", description: "إيقاف الصوت" },
  { command: "voiceon", description: "تشغيل الصوت" },
  { command: "voiceonce", description: "تشغيل الصوت مرة واحدة" },
  { command: "voicesettings", description: "إعدادات الصوت" },
  { command: "voicethree", description: "تشغيل الصوت ثلاث مرات" },
  { command: "warn", description: "تحذير مستخدم" },
  { command: "warns", description: "تحذيرات مستخدم" },
  { command: "wordinfo", description: "كل حقول الكلمة" },
  // أوامر مستخدمين إضافية: منفَّذة لكنها ليست في ADMIN_COMMANDS.
  { command: "alias", description: "اختصار بحث فوري" },
  { command: "dailyquiz", description: "اختبار اليوم" },
  { command: "fav", description: "حفظ آخر كلمة بحثت عنها" },
  { command: "cert1", description: "شهادة المستوى الأول (من زر القائمة)" },
  { command: "cert2", description: "شهادة المستوى الثاني (من زر القائمة)" },
  { command: "getcode", description: "الحصول على الرقم الكودي (من زر القائمة)" },
  { command: "help", description: "عرض الأوامر والمساعدة" },
  { command: "k", description: "لوحة مفاتيح قبطية (اختصار)" },
  { command: "kbd", description: "لوحة مفاتيح قبطية (اختصار)" },
  { command: "lang", description: "تغيير لغة الواجهة" },
  { command: "links", description: "روابط القاموس: التطبيق والموقع والبوتات" },
  { command: "share", description: "مشاركة إعلان النسخة الثانية" },
  { command: "khmi", description: "مراقبة تسجيلات الإشعارات (KHMI)" },
  { command: "copticname", description: "كتابة اسمك بالحروف القبطية" },
  { command: "myfav", description: "كلماتك المفضلة" },
  { command: "mystats", description: "إحصاءاتك ونقاطك" },
  { command: "points", description: "منح أو خصم نقاط" },
  { command: "preview", description: "معاينة كلمة أو رسالة قبل النشر" },
  { command: "quiz", description: "اختبار قصير" },
  { command: "recent", description: "آخر الكلمات التي بحثت عنها" },
  { command: "hangman", description: "لعبة الشنق" },
  { command: "pronounce", description: "نطق الكلمة" },
  { command: "streak", description: "سلسلة أيام التعلم" },
  { command: "wod", description: "كلمة اليوم" },
  // من حزمة المستخدمين الاحترافية (pro-user2).
  { command: "subscribe", description: "الاشتراك في كلمة اليوم" },
  { command: "unsubscribe", description: "إلغاء الاشتراك في كلمة اليوم" },
  { command: "daily", description: "كلمة اليوم" },
  { command: "compare", description: "مقارنة كلمتين" },
  { command: "examples", description: "أمثلة على استخدام كلمة" },
  { command: "wordoftheday", description: "كلمة اليوم" },
  { command: "quiz2", description: "اختبار متقدم" },
  { command: "exportmydata", description: "تصدير بياناتي" },
  { command: "donate", description: "التبرع لدعم البوت" },
  { command: "about", description: "عن البوت" },
  { command: "clearhistory", description: "مسح سجل بحثي" },
  { command: "favorites", description: "كلماتي المفضلة" },
  { command: "mywords", description: "كلماتي المحفوظة" },
  { command: "removefav", description: "حذف كلمة من المفضلة" },
  { command: "contribute", description: "المساهمة بكلمة جديدة" },
  { command: "suggestword", description: "اقتراح كلمة جديدة" },
  { command: "invite", description: "دعوة صديق" },
  { command: "feedback", description: "إرسال ملاحظات" },
  { command: "bug", description: "الإبلاغ عن خطأ" },
  { command: "quizstats", description: "إحصاءات اختباراتي" },
  { command: "notify", description: "إعدادات الإشعارات" },
];
// كل أوامر البوت بلا تكرار: ADMIN_COMMANDS أولًا (بترتيبها)، ثم الإضافيات.
function allBotCommands() {
  const seen = new Set();
  const out = [];
  for (const entry of [...ADMIN_COMMANDS, ...EXTRA_BOT_COMMANDS]) {
    const name = String(entry?.command ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({ command: name, description: String(entry?.description ?? "") });
  }
  return out;
}
// ---------------------------------------------------------------------------
// كل الأوامر كأزرار inline في /admin، مرتبة في قوائم بأسماء عربية — مثل
// أقسام اللوحة نفسها (الإحصاءات، الأصوات، ...). كل أمر في قسم واحد فقط،
// والزر يشغّل أمره كما لو كُتب باليد. الأوامر المدمرة (تمسح بيانات فورًا
// بلا تأكيد من الكود نفسه) تطلب تأكيدًا أولًا قبل التشغيل.
const ALL_COMMANDS_DANGEROUS = new Set(["resetstats", "purgeinactive", "resetsessions"]);
const ALL_COMMANDS_CATEGORIES = [
  { id: "main", title: "⭐ الأوامر الأساسية", commands: ["start", "keyboard", "learn", "menu", "search", "app", "contact", "random", "help", "admin", "dashboard", "about", "cancel", "k", "kbd", "lang", "links", "share", "khmi", "copticname"] },
  { id: "stats", title: "📊 الإحصاءات والتقارير", commands: ["usage", "analytics", "topusers", "growth", "usercount", "searchstats", "topwords", "misses", "livewords", "hourly", "dictstats", "wordcount", "fieldreport", "statuspage", "digest", "weekly", "reports", "reportclose", "adminscore", "usertimeline", "trace", "searchcount", "liveusers", "conversations", "userchat", "livemon", "livesearch", "retention", "ops", "funnel", "cohorts", "reflinks", "searchhistory", "report"] },
  { id: "voices", title: "🎙 الأصوات", commands: ["record", "record_choose", "record_select", "record_stop", "record_voice", "voice_delete", "voice_delete_all", "voice_delete_many", "voicecoverage", "voiceoff", "voiceon", "voiceonce", "voicesettings", "voicethree", "noaudio", "nopronounce", "uploadaudio", "rebuildvoice", "voicegaps", "pronounce"] },
  { id: "drive", title: "☁️ Drive والمزامنة", commands: ["drive", "syncdrive", "syncusers", "syncall", "synccancel", "syncreset", "syncstatus", "synctest", "syncwatch", "importusers", "importsheet", "importlearn", "setdrive", "setarchive", "resync"] },
  { id: "users", title: "👥 المستخدمون", commands: ["users", "userlookup", "userinfo", "userfind", "userhistory", "userdelete", "usernote", "usernotes", "ban", "unban", "banlist", "tempban", "warn", "warns", "resetwarns", "inactive", "purge", "resetuser", "setpoints", "addpoints", "leaderboard", "points", "purgeinactive", "blockedusers"] },
  { id: "dict", title: "📖 القاموس", commands: ["dicthealth", "wordsearch", "wordinfo", "translate", "similar", "startswith", "longest", "letterstats", "alphabet", "copticdate", "origins", "vocab", "duplicates", "findempty", "gapfill", "wordaudit", "exportcsv", "exportfull", "export", "backup", "backupauto", "dictversion", "sheetdiff", "deleteword", "bulkadd", "bulkedit", "randomword", "integrity", "dups", "emptymeaning"] },
  { id: "broadcast", title: "📢 البث والإرسال", commands: ["broadcast", "poll", "pollresults", "pollclose", "startbroadcast", "stopbroadcast", "bcpause", "bcresume", "bccancel", "bcspeed", "testbroadcast", "broadcaststats", "targeted", "segment", "templateslib", "tplsave", "tplsend", "announce", "maintadv", "maintadvstatus", "maintadvcancel", "massdm", "msg", "schedule", "schedules", "unschedule", "autoreply", "optout", "optoutstats", "addevent", "events", "delevent"] },
  { id: "system", title: "⚙️ أدوات النظام", commands: ["health", "healthcheck", "uptime", "botinfo", "sessionlist", "kill", "resetsessions", "clearcache", "cacheinfo", "limits", "slowmode", "maintenance", "setmaintmsg", "setbanmsg", "feature", "errors", "auditlog", "adminaudit", "securitylog", "setcommands", "setbotname", "setbotabout", "setbotdescription", "setshortdesc", "setlang", "setmenubutton", "setwod", "setwodtest", "note", "alias", "motd", "rules", "searchlimit", "usagealert", "recover", "recoverusers", "apikey", "whereami", "snapshot", "preview", "logchannel", "ping", "debug"] },
  { id: "advanced", title: "🔧 أدوات متقدمة", commands: ["exportaudit", "exporterrors", "exportmisses", "exportbans", "exportsecurity", "exportsearch", "resetstats", "newhelp", "a2help", "proadmin", "prohelp", "apanel", "strings", "setstring", "resetstring", "cleanup", "maintplan", "teamnote", "teamnotes", "teamassign", "teamdone", "rollout", "rolloutallow", "rolloutdeny", "rollouts", "selfcheck", "configexport", "webhook", "envcheck", "dostat", "bottest"] },
  { id: "learn", title: "🎓 التعلم والاختبارات", commands: ["quiz", "quiz2", "quizstats", "dailyquiz", "streak", "hangman", "guess", "daily", "wod", "wordoftheday", "fav", "favorites", "myfav", "mywords", "removefav", "mystats", "recent", "gamify", "badges", "exportanki", "examples", "compare", "cert1", "cert2", "getcode"] },
  { id: "support", title: "💬 الدعم والتواصل", commands: ["support", "tickets", "ticket", "ticketclose", "mytickets", "reply", "feedback", "bug", "suggest", "suggestword", "suggestions", "contribute", "invite", "myref", "toptop", "refinfo", "donate", "donation", "subscribe", "unsubscribe", "notify", "exportmydata", "clearhistory", "alerts", "exitsupport"] },
  { id: "security", title: "🔐 الأمان والصلاحيات", commands: ["2fa", "password", "unlock", "lockdown", "verifygate", "captcha", "ratewarn", "ratelimit", "blacklist", "whitelist", "antispam", "spamlist", "spamclear", "setrole", "roles", "myrole", "admins"] },
  { id: "menus", title: "🎛 القوائم والبوت", commands: ["menuadmin", "menueditor", "addmenu", "addbutton", "delmenu", "delbutton", "movebtn", "addvideo", "videolist", "delvideo", "toptags", "welcomemedia", "welcomesticker", "leavemsg", "setjoinmsg", "editwelcome", "resetwelcome", "pin", "pinhere", "unpin", "hidebutton", "hiddenbuttons", "showbutton"] },
];
function allCommandsCategory(id) {
  const cat = ALL_COMMANDS_CATEGORIES.find((c) => c.id === id);
  if (!cat) return null;
  const byName = new Map(allBotCommands().map((c) => [c.command, c]));
  return { ...cat, commands: cat.commands.map((name) => byName.get(name)).filter(Boolean) };
}
function allCommandsCategoryPage(id) {
  const cat = allCommandsCategory(id);
  if (!cat) return null;
  const rows = [];
  for (let i = 0; i < cat.commands.length; i += 2) {
    rows.push(cat.commands.slice(i, i + 2).map((c) => ({ text: `/${c.command}`, callback_data: `ad|run|${c.command}|${id}` })));
  }
  rows.push([{ text: "🏠 اللوحة", callback_data: "ad|page|home" }]);
  return {
    text: `📋 <b>${escapeHtml(cat.title)}</b> (${cat.commands.length} أمر)\nاضغط أي أمر لتشغيله مباشرة.`,
    reply_markup: { inline_keyboard: rows },
  };
}
async function showAllCommandsCategory(env, chatId, messageId, id) {
  const page = allCommandsCategoryPage(id);
  if (!page) return;
  if (messageId != null) {
    const edited = await telegram(env, "editMessageText", { chat_id: chatId, message_id: messageId, text: page.text, parse_mode: "HTML", reply_markup: page.reply_markup });
    if (edited?.ok || String(edited?.description ?? "").includes("not modified")) return;
  }
  await telegram(env, "sendMessage", { chat_id: chatId, text: page.text, parse_mode: "HTML", reply_markup: page.reply_markup });
}
async function runAdminCommand(env, chatId, userId, commandText, ctx) {
  // شغّل الأمر كما لو كتبه الأدمن بيده: نفس مسار الرسائل العادي بكل فحوصه.
  await handleUpdate({ message: { message_id: (Date.now() % 2147483647) || 1, chat: { id: chatId, type: "private" }, from: { id: userId }, text: commandText, date: Math.floor(Date.now() / 1000) } }, env, ctx);
}
async function sendAdminDashboard(env, chatId, messageId = undefined, page = "home") {
  const payload = { chat_id: chatId, text: await adminDashboardText(env, page), parse_mode: "HTML", reply_markup: adminMenuMarkup(page) };
  if (messageId != null) {
    const edited = await telegram(env, "editMessageText", { ...payload, message_id: messageId });
    if (edited?.ok || String(edited?.description ?? "").includes("not modified")) return;
  }
  await telegram(env, "sendMessage", payload);
}
async function setAdminFlow(env, userId, flow) {
  const user = (await getUser(env, userId)) ?? {};
  await saveUser(env, userId, { ...user, adminFlow: flow });
}
async function clearAdminFlow(env, userId) {
  const user = (await getUser(env, userId)) ?? {};
  const { adminFlow, ...rest } = user;
  await saveUser(env, userId, rest);
}
async function handleAdminFlow(env, message, userId, user, text) {
  const flow = user?.adminFlow;
  if (!flow || !text || text.startsWith("/")) return false;
  // The mb_* wizard was replaced by the /menuadmin bottom-button studio.
  if (String(flow.kind ?? "").startsWith("mb_")) { await clearAdminFlow(env, userId); return false; }
  if (flow.kind === "dict_find") { await clearAdminFlow(env, userId); await beginDictionaryEdit(env, message.chat.id, userId, text); return true; }
  if (flow.kind === "delete_find") { await clearAdminFlow(env, userId); await beginDeleteWord(env, message.chat.id, userId, text); return true; }
  if (flow.kind === "mb_newmenu_title") {
    const title = cleanMenuTitle(text);
    if (!title) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ أرسل عنوانًا صحيحًا للقائمة (حتى 80 حرفًا)." }); return true; }
    await setAdminFlow(env, userId, { kind: "mb_newmenu_text", title, parentId: flow.parentId ?? null });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `🔘 العنوان: «${escapeHtml(title)}»\n\nأرسل الآن نص الرسالة التي تظهر عند فتح القائمة (حتى 3000 حرف). للإلغاء أرسل /cancel.`, parse_mode: "HTML" });
    return true;
  }
  if (flow.kind === "mb_newmenu_text") {
    const stored = await loadMenus(env);
    const { menus, menu } = addMenu(stored, { title: flow.title, text, parentId: flow.parentId ?? null });
    if (!menu) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ تعذّر إنشاء القائمة (ربما وصلت إلى 20 قائمة)." }); return true; }
    await saveMenus(env, menus);
    await clearAdminFlow(env, userId);
    await logAdminAction(env, userId, "addmenu", menu.title);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم إنشاء القائمة «${escapeHtml(menu.title)}».\nأضف أزرارها من /menuadmin أو بـ /addbutton ${escapeHtml(menu.id)}\nجرّبها بـ /menu`, parse_mode: "HTML" });
    return true;
  }
  if (flow.kind === "mb_menu_text") {
    const stored = await loadMenus(env);
    const menu = findMenu(stored, flow.menuId);
    if (!menu) { await clearAdminFlow(env, userId); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ القائمة غير موجودة." }); return true; }
    const next = normalizeMenus(stored).menus.map((m) => (m.id === menu.id ? { ...m, text: cleanMenuText(text) || m.title } : m));
    await saveMenus(env, { menus: next });
    await clearAdminFlow(env, userId);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم تحديث نص قائمة «${escapeHtml(menu.title)}».` });
    return true;
  }
  if (flow.kind === "mb_addbtn_label") {
    const label = cleanButtonLabel(text);
    if (!label) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ أرسل عنوانًا صحيحًا للزر (حتى 40 حرفًا)." }); return true; }
    await promptAddButtonContent(env, message.chat.id, userId, { ...flow, label });
    return true;
  }
  if (flow.kind === "mb_addbtn_content") {
    const kind = flow.actionKind;
    let content = null;
    if (kind === "text") {
      if (!text.trim()) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ أرسل نصًا غير فارغ." }); return true; }
      content = { text: text.slice(0, 3000) };
    } else if (kind === "popup") {
      if (!text.trim()) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ أرسل نصًا غير فارغ." }); return true; }
      content = { text: text.slice(0, 200) };
    } else if (kind === "url") {
      const url = cleanUrl(text);
      if (!url) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ الرابط غير صالح — أرسل رابطًا يبدأ بـ https://" }); return true; }
      content = { url };
    } else if (kind === "command") {
      const command = cleanCommand(text);
      if (!command) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `❌ أمر غير متاح. المتاح: ${ALLOWED_COMMANDS.join(" ")}` }); return true; }
      content = { command };
    } else {
      await clearAdminFlow(env, userId);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ نوع زر غير معروف." });
      return true;
    }
    await createMenuButtonFromFlow(env, message.chat.id, userId, flow, content);
    return true;
  }
  if (flow.kind === "mb_addbtn_target") {
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔘 اختر القائمة الفرعية من الأزرار أعلاه، أو /cancel للإلغاء." });
    return true;
  }
  if (flow.kind === "mb_addbtn_media") {
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔘 بانتظار الوسائط: أرسل الصورة/الفيديو/الصوت/الملف، أو /cancel للإلغاء." });
    return true;
  }
  if (flow.kind === "mb_editbtn_label") {
    const stored = await loadMenus(env);
    const menu = findMenu(stored, flow.menuId);
    const button = findButton(menu, flow.buttonId);
    if (!button) { await clearAdminFlow(env, userId); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ الزر غير موجود." }); return true; }
    const label = text.trim() === "-" ? button.label : cleanButtonLabel(text);
    if (!label) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ أرسل عنوانًا صحيحًا للزر، أو - للإبقاء عليه." }); return true; }
    if (button.kind === "text" || button.kind === "popup" || button.kind === "url") {
      await setAdminFlow(env, userId, { ...flow, kind: "mb_editbtn_content", label });
      const hint = button.kind === "text" ? "أرسل النص الجديد للزر، أو - للإبقاء عليه." : button.kind === "popup" ? "أرسل نص التنبيه الجديد، أو - للإبقاء عليه." : "أرسل الرابط الجديد، أو - للإبقاء عليه.";
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✏️ العنوان الجديد: «${escapeHtml(label)}»\n\n${hint} للإلغاء أرسل /cancel.`, parse_mode: "HTML" });
      return true;
    }
    const { menus, button: updated } = updateButton(stored, flow.menuId, flow.buttonId, { label });
    if (!updated) { await clearAdminFlow(env, userId); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ تعذّر التعديل." }); return true; }
    await saveMenus(env, menus);
    await clearAdminFlow(env, userId);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم تحديث الزر إلى «${escapeHtml(label)}».` });
    return true;
  }
  if (flow.kind === "mb_editbtn_content") {
    const stored = await loadMenus(env);
    const menu = findMenu(stored, flow.menuId);
    const button = findButton(menu, flow.buttonId);
    if (!button) { await clearAdminFlow(env, userId); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ الزر غير موجود." }); return true; }
    const patch = { label: flow.label };
    if (text.trim() !== "-") {
      if (button.kind === "text") patch.text = text.slice(0, 3000);
      else if (button.kind === "popup") patch.text = text.slice(0, 200);
      else if (button.kind === "url") {
        const url = cleanUrl(text);
        if (!url) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ الرابط غير صالح — أرسل رابطًا يبدأ بـ https://" }); return true; }
        patch.url = url;
      }
    }
    const { menus, button: updated } = updateButton(stored, flow.menuId, flow.buttonId, patch);
    if (!updated) { await clearAdminFlow(env, userId); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ تعذّر التعديل." }); return true; }
    await saveMenus(env, menus);
    await clearAdminFlow(env, userId);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم تحديث الزر «${escapeHtml(updated.label)}».` });
    return true;
  }
  if (flow.kind === "tpl_name") {
    // The user pressed a template name; the actual content arrives via the broadcast flow.
    await clearAdminFlow(env, userId);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ أرسل الآن محتوى القالب ليُحفظ تحت هذا الاسم." });
    return true;
  }
  if (flow.kind === "dict_value" && Number.isInteger(flow.col) && flow.col >= 0) { await updateDictionaryField(env, message, userId, flow, text); return true; }
  if (flow.kind === "dict_new" && Number.isInteger(flow.col) && flow.col >= 0) { await updateDictionaryNewField(env, message, userId, flow, text); return true; }
  // A dictionary edit/add flow is active but no column was chosen yet: remind instead of clearing.
  if (flow.kind === "dict_value" || flow.kind === "dict_new" || flow.kind === "delete_pending") {
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ اضغط أولاً على زر الإجراء المطلوب من الرسالة (عمود / تأكيد حذف)، ثم أرسل القيمة." });
    return true;
  }
  await clearAdminFlow(env, userId);
  if (flow === "setdrive") await setDriveConfig(env, message, text);
  else if (flow === "setarchive") await setArchiveChat(env, message, text);
  else if (flow === "deleteone") await askDeleteVoice(env, message.chat.id, text);
  else if (flow === "deletemany") await askDeleteManyVoices(env, message.chat.id, userId, user, text);
  else if (flow === "findempty_wait" || flow.kind === "findempty_wait") { await clearAdminFlow(env, userId); await sendFindEmptyReport(env, message.chat.id, text); return true; }
  else if (flow === "importusers" || flow.kind === "importusers") { await clearAdminFlow(env, userId); await importUserIds(env, message.chat.id, text); return true; }
  else if (flow === "replyto" || flow.kind === "replyto") { await clearAdminFlow(env, userId); await sendReplyToUser(env, message.chat.id, flow.target ?? flow, text); return true; }
  else if (flow === "bulk_add" || flow.kind === "bulk_add") { await clearAdminFlow(env, userId); await bulkAddDictionaryWords(env, message.chat.id, text); return true; }
  return true;
}
async function handleAdminDashboardCallback(env, callback, ctx) {
  if (!isAdmin(env, callback.from?.id)) return;
  const chatId = callback.message?.chat?.id;
  if (!chatId) return;
  await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
  const parts = String(callback.data ?? "").split("|");
  const action = parts[1];
  const page = parts[2] ?? "home";
  if (action === "page") { await sendAdminDashboard(env, chatId, callback.message.message_id, page); return; }
  if (action === "refresh") { await sendAdminDashboard(env, chatId, callback.message.message_id, "home"); return; }
  if (action === "drive") { await telegram(env, "sendMessage", { chat_id: chatId, text: await driveStatusText(env), parse_mode: "HTML", disable_web_page_preview: true }); return; }
  if (action === "syncvoices") { await telegram(env, "sendMessage", { chat_id: chatId, text: "⏳ بدأت مزامنة الأصوات مع Drive وupload…" }); await inBackground(ctx, syncPendingVoices(env, chatId, recorderInfo(callback.from, await getUser(env, callback.from.id), callback.from.id))); return; }
  if (action === "syncusers") { await telegram(env, "sendMessage", { chat_id: chatId, text: "⏳ بدأت مزامنة المستخدمين القدامى والجدد…" }); await inBackground(ctx, syncUsersBatch(env, chatId)); return; }
  if (action === "record") { await beginVoiceRecording(env, chatId, callback.from.id, await getUser(env, callback.from.id) ?? {}); return; }
  if (action === "recordchoose") { await beginVoiceChoice(env, chatId, callback.from.id, await getUser(env, callback.from.id) ?? {}); return; }
  if (action === "recordstop") { await stopVoiceRecording(env, chatId, callback.from.id, await getUser(env, callback.from.id) ?? {}); return; }
  if (action === "deleteall") { await askDeleteManyVoices(env, chatId, callback.from.id, await getUser(env, callback.from.id) ?? {}, "", true); return; }
  if (action === "dictedit") { await setAdminFlow(env, callback.from.id, { kind: "dict_find" }); await telegram(env, "sendMessage", { chat_id: chatId, text: "📖 أرسل الكلمة القبطية كما تظهر في القاموس للبحث عن صفها." }); return; }
  if (action === "dictfield") { await chooseDictionaryField(env, callback); return; }
  if (action === "dictpick") {
    const row = Number(parts[2]);
    const col = Number(parts[3] ?? -1);
    await openDictionaryEditByRow(env, chatId, callback.from.id, row, col >= 0 ? col : null);
    return;
  }
  if (action === "dictnew") { await beginDictionaryNew(env, chatId, callback.from.id); return; }
  if (action === "dictsave") { await saveDictionaryNew(env, callback); return; }
  if (action === "dictcancel") { await clearAdminFlow(env, callback.from.id); await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ تم إلغاء إضافة الكلمة الجديدة." }); return; }
  if (action === "analytics") { await sendAnalyticsReport(env, chatId); return; }
  if (action === "auditlog") { await sendAuditLogReport(env, chatId); return; }
  if (action === "exportdict") { await exportDictionary(env, chatId); return; }
  if (action === "exportusers") { await exportUsersCsv(env, chatId); return; }
  if (action === "backup") { await sendBackup(env, chatId); return; }
  if (action === "delpick") {
    const row = Number(parts[2]);
    const record = records[row - 2];
    if (!record) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ الصف غير موجود." }); return; }
    await setAdminFlow(env, callback.from.id, { kind: "delete_pending", row });
    await telegram(env, "sendMessage", { chat_id: chatId, text: `🗑 تأكيد حذف الصف <b>${row}</b>؟\nالكلمة: <b>${escapeHtml(String(record.coptic ?? "").slice(0, 60))}</b>\nالمعنى: ${escapeHtml(String(record.meaning ?? "").slice(0, 80))}`, parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: "✅ نعم، احذف الصف", callback_data: `ad|delconfirm|${row}` }, { text: "❌ إلغاء", callback_data: "ad|delcancel" }]] } });
    return;
  }
  if (action === "delconfirm") { await confirmDeleteWord(env, callback, Number(parts[2])); return; }
  if (action === "delcancel") { await clearAdminFlow(env, callback.from.id); await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ تم إلغاء الحذف." }); return; }
  if (action === "sugapp" || action === "sugrej") {
    const entry = await takeSuggestion(env, parts[2]);
    if (!entry) { await telegram(env, "sendMessage", { chat_id: chatId, text: "⚠️ الاقتراح لم يعد موجودًا (تمت معالجته مسبقًا)." }); return; }
    if (action === "sugrej") { await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ تم رفض الاقتراح: ${escapeHtml(String(entry.text).slice(0, 80))}` }); return; }
    // Approve: parse "coptic — meaning" and append to the sheet.
    const split = String(entry.text).split(/\s*[—\-]\s*/u, 2);
    const values = new Array(11).fill("");
    values[0] = (split[0] ?? entry.text).trim().slice(0, 80);
    values[2] = (split[1] ?? entry.text).trim().slice(0, 200);
    const config = await driveConfig(env);
    if (!config) { await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ لم يتم ربط Google Sheets." }); return; }
    let result;
    try { result = await callAppsScript(config, { action: "dictionary_append", values, by: { id: "813894692" } }); }
    catch (error) { result = { ok: false, error: error instanceof Error ? error.message : "تعذّر الاتصال" }; }
    if (!result.ok) {
      const err = String(result.error ?? "");
      if (err.includes("unknown action") || err.includes("audio_base64")) await telegram(env, "sendMessage", { chat_id: chatId, text: "❌ نسخة Apps Script قديمة — انشر Code.gs مرة أخرى لإضافة الاقتراح." });
      else await telegram(env, "sendMessage", { chat_id: chatId, text: `❌ فشلت الإضافة: ${err}` });
      return;
    }
    const rec = { id: nextTempId() };
    for (let i = 0; i < DICTIONARY_LOCAL_FIELDS.length; i += 1) { const f = DICTIONARY_LOCAL_FIELDS[i]; if (f) rec[f] = result.values?.[i] ?? values[i] ?? ""; }
    records.push(rec);
    logAudit({ action: "dictionary_append", source: "suggestion", userId: entry.userId, row: result.row, values });
    await telegram(env, "sendMessage", { chat_id: chatId, text: `✅ تمت إضافة الاقتراح كصف رقم <b>${result.row}</b>.` });
    return;
  }
  if (action === "deleteword") { await setAdminFlow(env, callback.from.id, { kind: "delete_find" }); await telegram(env, "sendMessage", { chat_id: chatId, text: "🗑 أرسل الكلمة المراد حذفها من القاموس." }); return; }
  if (action === "duplicates") { await sendDuplicatesReport(env, chatId); return; }
  if (action === "dictstats") { await sendDictStats(env, chatId); return; }
  if (action === "users") { await sendUsersList(env, chatId, ""); return; }
  if (action === "errors") { await sendErrorLogReport(env, chatId); return; }
  if (action === "suggestions") { await sendSuggestionsList(env, chatId); return; }
  if (action === "maintoggle") { const on = !(await maintenanceOn(env)); await setMaintenance(env, on); await telegram(env, "sendMessage", { chat_id: chatId, text: on ? "🔧 تم تفعيل وضع الصيانة." : "✅ تم إيقاف وضع الصيانة." }); return; }
  if (action === "recover") { await recoverMissingUsers(env, chatId, ctx); return; }
  if (action === "bulkadd") { await setAdminFlow(env, callback.from.id, { kind: "bulk_add" }); await telegram(env, "sendMessage", { chat_id: chatId, text: "📥 أرسل الآن الكلمات، كل كلمة في سطر، مفصولة بـ | بهذا الترتيب:\nقبطي | النطق | المعنى | English | Français | Deutsch | اليوناني | الأصل | النوع\n\nالحقلان المطلوبان: القبطي والمعنى. اكتب — لحقل تريد تركه فاضيًا." }); return; }
  if (action === "blocked") { await listBlockedUsers(env, chatId); return; }
  const prompts = { deleteone: ["🗑 أرسل كلمة واحدة لحذف تسجيلها:", "deleteone"], deletemany: ["🗑 أرسل الكلمات مفصولة بعلامة | أو فاصلة:", "deletemany"], setdrive: ["🔗 أرسل رابط Apps Script المنتهي بـ /exec:", "setdrive"], setarchive: ["📦 أرسل رقم المجموعة، أو off لإيقاف الأرشيف:", "setarchive"] };
  if (prompts[action]) { await setAdminFlow(env, callback.from.id, prompts[action][1]); await telegram(env, "sendMessage", { chat_id: chatId, text: prompts[action][0] }); return; }
  if (action === "resetdrive") { await setDriveConfig(env, { chat: { id: chatId } }, "reset"); return; }
  if (action === "broadcast") { await beginBroadcast(env, chatId, callback.from.id, await getUser(env, callback.from.id) ?? {}); return; }
  if (action === "bcstatus") { await sendBroadcastStatus(env, chatId); return; }
  if (action === "commands") { commandMenuReady.delete("admin"); await ensureCommandMenu(env, callback.from.id); await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ تم تحديث قائمة أوامر الأدمن في Telegram." }); return; }
  if (action === "cmdcat") { await showAllCommandsCategory(env, chatId, callback.message?.message_id, String(parts[2] ?? "")); return; }
  if (action === "run") {
    const cmd = String(parts[2] ?? "");
    const catId = String(parts[3] ?? "");
    if (!cmd || !allBotCommands().some((c) => c.command === cmd)) return;
    if (ALL_COMMANDS_DANGEROUS.has(cmd)) {
      const confirmText = `⚠️ <b>/${escapeHtml(cmd)}</b> يمسح بيانات نهائيًا.\nمتأكد من التشغيل؟`;
      const confirmMarkup = { inline_keyboard: [[{ text: "✅ تأكيد التشغيل", callback_data: `ad|confirm|${cmd}|${catId}` }, { text: "❌ إلغاء", callback_data: `ad|cmdcat|${catId}` }]] };
      const edited = await telegram(env, "editMessageText", { chat_id: chatId, message_id: callback.message.message_id, text: confirmText, parse_mode: "HTML", reply_markup: confirmMarkup }).catch(() => null);
      if (!edited?.ok) await telegram(env, "sendMessage", { chat_id: chatId, text: confirmText, parse_mode: "HTML", reply_markup: confirmMarkup });
      return;
    }
    await runAdminCommand(env, chatId, callback.from.id, `/${cmd}`, ctx);
    return;
  }
  if (action === "confirm") {
    const cmd = String(parts[2] ?? "");
    const catId = String(parts[3] ?? "");
    if (!cmd || !ALL_COMMANDS_DANGEROUS.has(cmd)) return;
    await showAllCommandsCategory(env, chatId, callback.message?.message_id, catId);
    await runAdminCommand(env, chatId, callback.from.id, `/${cmd}`, ctx);
    return;
  }
  if (action === "clearflow") { await clearAdminFlow(env, callback.from.id); await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ تم مسح أي جلسة إدخال معلّقة." }); return; }
  if (action === "usage") { await sendUsageReport(env, chatId); return; }
  if (action === "botinfo") { await sendBotInfo(env, chatId); return; }
  // ---- Batch 3 dashboard actions ----
  if (action === "wod") {
    const config = await wordOfTheDayConfig(env);
    await telegram(env, "sendMessage", { chat_id: chatId, text: config?.word ? `☀️ كلمة اليوم: «${escapeHtml(config.word)}» → ${config.chatId} (آخر إرسال: ${config.lastSent ?? "لم يُرسل بعد"})\nلتغييرها أرسل: /setwod <كلمة>\nللإرسال الآن فورًا: /setwodtest` : "☀️ كلمة اليوم غير مضبوطة.\nأرسل: /setwod <كلمة> — وستُرسل إلى هذه المحادثة يوميًا.", parse_mode: "HTML" });
    return;
  }
  if (action === "autoreply") {
    const list = await autoReplies(env);
    await telegram(env, "sendMessage", { chat_id: chatId, text: list.length ? `🤖 الردود التلقائية (${list.length}):\n${list.map((r) => `• «${escapeHtml(r.trigger)}» → ${escapeHtml(r.reply.slice(0, 60))}`).join("\n")}\n\nإضافة: /autoreply تفعيل = الرد\nحذف: /autoreply حذف تفعيل` : "🤖 لا توجد ردود تلقائية.\nإضافة: /autoreply كلمة_التفويض = الرد", parse_mode: "HTML" });
    return;
  }
  if (action === "searchlimit") { const v = await dailySearchLimit(env); await telegram(env, "sendMessage", { chat_id: chatId, text: `⏳ الحد اليومي للبحث: <b>${v || "بلا حد"}</b>\nتغيير: /searchlimit <عدد> (0 = بلا حد)`, parse_mode: "HTML" }); return; }
  if (action === "usagealert") { const v = (await alertsConfig(env))?.threshold; await telegram(env, "sendMessage", { chat_id: chatId, text: `🚨 تنبيه الاستخدام: <b>${Number(v ?? 0) || "معطّل"}</b>\nتغيير: /usagealert <عدد> (0 = إيقاف)`, parse_mode: "HTML" }); return; }
  if (action === "tplsave") { await telegram(env, "sendMessage", { chat_id: chatId, text: "🧷 لحفظ قالب إرسال: أرسل /tplsave <اسم> ثم أرسل رسالة القالب.\nللإرسال لاحقًا: /tplsend <اسم>" }); return; }
  if (action === "optout") { await beginOptOutStats(env, chatId); return; }
  if (action === "purge") { await telegram(env, "sendMessage", { chat_id: chatId, text: "🧹 لحذف المستخدمين الخاملين: /purge <عدد الأيام> — مثال /purge 30" }); return; }
  if (action === "purgeconfirm") {
    const days = Number(page);
    const result = await storeCall(env, { op: "purge_inactive", limit: days });
    await telegram(env, "sendMessage", { chat_id: chatId, text: `🧹 تم حذف ${Number(result?.purged ?? 0).toLocaleString("en-US")} مستخدم خامل (أقدم من ${days} يومًا).` });
    return;
  }
  if (action === "purgecancel") { await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ تم إلغاء حذف الخاملين." }); return; }
  if (action === "resetuser") { await telegram(env, "sendMessage", { chat_id: chatId, text: "🔄 لتنظير مستخدم: /resetuser <user_id>" }); return; }
  if (action === "pinmenu") { await telegram(env, "sendMessage", { chat_id: chatId, text: "📌 أدوات التثبيت (اجعل البوت مشرفًا أولًا):\n/pin <message_id> أو رد على رسالة بـ /pinhere\n/unpin — فك كل الرسائل المثبتة" }); return; }
  if (action === "health") { await sendHealthCheck(env, chatId); return; }
  if (action === "uptime") { await sendUptime(env, chatId); return; }
  if (action === "mynotes") {
    const all = await adminNotes(env);
    const mine = all[String(callback.from.id)];
    await telegram(env, "sendMessage", { chat_id: chatId, text: mine ? `📝 ملاحظتك:\n${escapeHtml(mine.note)}\n(${mine.at})` : "📝 لا توجد ملاحظة. احفظ واحدة: /note نص الملاحظة", parse_mode: "HTML" });
    return;
  }
  if (action === "exportuserscsv") { await exportUsersCsv(env, chatId); return; }
  // ---- Batch 4 dashboard callbacks ----
  if (action === "integrity") { await sendIntegrityReport(env, chatId); return; }
  if (action === "topusers") { await sendTopUsersReport(env, chatId); return; }
  if (action === "hourly") { await sendHourlyReport(env, chatId); return; }
  if (action === "nopronounce") { await sendMissingPronounceReport(env, chatId); return; }
  if (action === "noaudio") { await sendMissingAudioReport(env, chatId); return; }
  if (action === "livesearch") { await sendLiveSearchesReport(env, chatId); return; }
  if (action === "adminaudit") { await sendAdminAuditReport(env, chatId); return; }
  if (action === "clearcache") { invalidateAllCaches(); await logAdminAction(env, callback.from.id, "clearcache"); await telegram(env, "sendMessage", { chat_id: chatId, text: "✅ تم مسح كل الكاش." }); return; }
  if (action === "features") { await telegram(env, "sendMessage", { chat_id: chatId, text: await featureFlagsText(env), parse_mode: "HTML" }); return; }
  if (action === "featoggle") {
    const flag = parts[2]; if (!Object.prototype.hasOwnProperty.call(FEATURE_DEFAULTS, flag)) return;
    const flags = await featureFlags(env); const on = flags[flag] === false;
    await setFeatureFlag(env, flag, on); await logAdminAction(env, callback.from.id, "feature", `${flag}=${on}`);
    await telegram(env, "sendMessage", { chat_id: chatId, text: `✅ ميزة «${flag}» ${on ? "مفعّلة" : "موقوفة"}.` }); return;
  }
  if (action === "testbroadcast") { const admins = adminIds(env); for (const id of admins) await telegram(env, "sendMessage", { chat_id: id, text: "🧪 رسالة تجريبية من الإرسال الجماعي." }).catch(() => null); await telegram(env, "sendMessage", { chat_id: chatId, text: `✅ تم الإرسال التجريبي إلى ${admins.length} أدمن.` }); return; }
  if (action === "bcpause") { await setBroadcastControl(env, { paused: true }); await telegram(env, "sendMessage", { chat_id: chatId, text: "⏸️ تم إيقاف البث مؤقتًا." }); return; }
  if (action === "bcresume") { await setBroadcastControl(env, { paused: false }); await telegram(env, "sendMessage", { chat_id: chatId, text: "▶️ تم استئناف البث." }); return; }
  if (action === "resetstats") { await resetAnalyticsData(env, chatId); await logAdminAction(env, callback.from.id, "resetstats"); return; }
  if (action === "exportsearch") { await exportSearchHistoryCsv(env, chatId); return; }
  if (action === "findempty") { await setAdminFlow(env, callback.from.id, { kind: "findempty_wait" }); await telegram(env, "sendMessage", { chat_id: chatId, text: "✏️ أرسل اسم الحقل (A-I أو coptic/meaning/pronunciation/...) للعثور على الخلايا الفاضية فيه." }); return; }
}
// FAQ direct entry, shared by the normal flow and the first-time name
// gate (9 Dec 2026): given a matchFaq result, send that intent's normal
// reply. The caller decides what happens next (the normal flow returns;
// the name gate re-asks for the name and stays in the gate). Every
// branch handles the intent — the function always returns true.
// The parallel search plan was prepared for the raw text, so the
// meaning/translate-one-word branches must not use it — sendSearch
// prepares a fresh plan for the word.
async function dispatchFaqIntent(env, message, userId, user, faq, ctx) {
  if (faq.id === "translateOneWord" || faq.id === "meaningWord") {
    // One-word translate request / «معنى كلمة X» is the dictionary:
    // search the word itself («ترجم سلام» searches «سلام»,
    // «عايز اعرف معنى كلمة نعمة» searches «نعمة»).
    await sendSearch(env, message.chat.id, faq.word, 0, undefined, ctx, message.message_id);
    return true;
  }
  if (faq.id === "translatePhrase") {
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: faq.answer });
    return true;
  }
  if (faq.id === "codeError") {
    // Code error in the exam (user 4 Dec ~07:09, Telegram link
    // ~07:15): his exact words + https://telegram.me/Abraam55 —
    // the reply text carries the link, nothing else is added.
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: faq.answer });
    return true;
  }
  if (faq.id === "pronounceAny") {
    // Pronounce ANY word, no word named (10 Dec 2026): the exact
    // reply «نعم، قم بكتابة أي كلمة للبحث», nothing else.
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: faq.answer });
    return true;
  }
  if (faq.id === "getcode") {
    await beginGetCodeFlow(env, message.chat.id, userId);
    return true;
  }
  if (faq.id === "certificate") {
    await saveUser(env, userId, { ...(user ?? {}), faqCertLevel: true });
    patchRegisteredCache(userId, { faqCertLevel: true });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: FAQ_CERT_LEVEL_TEXT });
    return true;
  }
  // Learning, oral quiz and electronic exam share ONE entry: the
  // level choice by number, then that level's lesson menu
  // (faqLearnLevel + FAQ_LEARN_LEVEL_TEXT + openReplyMenu).
  if (faq.id === "learning" || faq.id === "oralQuiz" || faq.id === "electronicExam") {
    await saveUser(env, userId, { ...(user ?? {}), faqLearnLevel: true });
    patchRegisteredCache(userId, { faqLearnLevel: true });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: FAQ_LEARN_LEVEL_TEXT });
    return true;
  }
  if (faq.id === "name") {
    // A name in the message → the Coptic name itself, at once.
    if (faq.name) {
      const reply = copticNameReply(faq.name);
      if (reply) {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: reply });
        return true;
      }
    }
    // No name in the message («عايز اسمي») → the registered name.
    if (user?.name) {
      const reply = copticNameReply(user.name);
      if (reply) {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: reply });
        return true;
      }
    }
    // No name anywhere → ask for the name directly (a prompt, not a
    // pointer — the existing copticNameAwaiting flow).
    await saveUser(env, userId, { ...(user ?? {}), copticNameAwaiting: true });
    patchRegisteredCache(userId, { copticNameAwaiting: true });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✍️ اكتب اسمك بالعربي أو بالإنجليزي:" });
    return true;
  }
  if (faq.id === "botinfo") {
    // Main menu (user 4 Dec ~06:30): the /start menu itself — the
    // welcome (photo + main reply keyboard) and the commands list.
    await sendWelcome(env, message.chat.id, user?.name ?? displayName(message.from));
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: await buildCommandsHelpText(env, userId), parse_mode: "HTML", disable_web_page_preview: true });
    return true;
  }
  if (faq.id === "download") {
    // Download intent wants the LINKS LIST, not the announcement
    // (user correction 4 Dec ~07:23).
    await sendLinksList(env, message.chat.id);
    return true;
  }
  if (faq.id === "donate") {
    // Donate intent (10 Dec 2026): the canonical donate text, one
    // plain-text message — no media, no buttons. Answered here and
    // re-asked for the name by the awaitingName gate, exactly like
    // the other FAQ intents (the gate calls this dispatcher, then
    // re-sends FIRST_TIME_TEXT and stays in the gate).
    await sendDonate(env, message.chat.id, user, message);
    return true;
  }
  if (faq.id === "keyboard") {
    await openCopticKeyboard(env, message.chat.id, message.message_id);
    return true;
  }
  return false;
}
async function handleUpdate(update, env, ctx) {
  userMemoFor(env)?.clear();
  normalizeMemo.clear();
  if (update.inline_query) {
    trackUsage("inline");
    inBackground(ctx, flushAnalyticsSnapshot(env));
    await answerInline(env, update.inline_query);
    return;
  }
  if (update.callback_query) {
    const callback = update.callback_query;
    if (String(callback.data ?? "").startsWith("tpl|")) {
      await handleTemplateCallback(env, callback);
      return;
    }
    if (String(callback.data ?? "").startsWith("hid|")) {
      await handleHiddenUiCallback({ env, callback });
      return;
    }
    if (String(callback.data ?? "").startsWith("bc|")) {
      await handleBroadcastCallback(env, callback);
      return;
    }
    if (String(callback.data ?? "").startsWith("a2|")) {
      await adminExtras2.handleCallback({ env, callback });
      return;
    }
    if (String(callback.data ?? "").startsWith("aps|")) {
      if (isAdmin(env, callback.from?.id)) await adminSuite.handlePanelCallback({ env, callback });
      else await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id }).catch(() => null);
      return;
    }
    if (String(callback.data ?? "").startsWith("ap|")) {
      await adminPro.handleCallback({ env, callback });
      return;
    }
    if (String(callback.data ?? "").startsWith("pa2|")) { await proAdmin2.handleCallback({ env, callback }); return; }
    if (String(callback.data ?? "").startsWith("pu2|")) { await proUser2.handleCallback({ env, callback }); return; }
    if (String(callback.data ?? "").startsWith("ad|")) {
      await handleAdminDashboardCallback(env, callback, ctx);
      return;
    }
    const replyToMatch = /^replyto\|(\d+)$/u.exec(callback.data ?? "");
    if (replyToMatch) {
      await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
      if (isAdmin(env, callback.from?.id)) {
        const target = replyToMatch[1];
        const admin = (await getUser(env, callback.from.id)) ?? {};
        await saveUser(env, callback.from.id, { ...admin, adminFlow: { kind: "replyto", target } });
        await telegram(env, "sendMessage", { chat_id: callback.message?.chat?.id, text: `✏️ اكتب نص الرد الآن وسيُرسل مباشرة إلى المستخدم <code>${escapeHtml(target)}</code>.\n/cancel للإلغاء.`, parse_mode: "HTML" });
      }
      return;
    }
    const unbanMatch = /^unban\|(\d+)$/u.exec(callback.data ?? "");
    if (unbanMatch) {
      await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
      if (isAdmin(env, callback.from?.id)) {
        const id = unbanMatch[1];
        const user = (await getUser(env, id)) ?? {};
        const updated = { ...user, blocked: false, blockedAt: undefined, blockedReason: undefined };
        await saveUser(env, id, updated);
        await pushUsers(env, [userSheetRow(id, updated)]);
        await telegram(env, "sendMessage", { chat_id: callback.message?.chat?.id, text: `✅ تم فك حظر المستخدم <code>${escapeHtml(id)}</code>.`, parse_mode: "HTML" });
      }
      return;
    }
    const quizMatch = /^qz\|(\d)$/u.exec(callback.data ?? "");
    if (quizMatch) {
      await handleQuizAnswer(env, callback);
      return;
    }
    // menu builder: "mba|" is the admin panel, "mb|open|" opens a menu,
    // "mb|root" opens the root menu list (Home under a lesson),
    // "mb|btn|" presses a button on a menu.
    // Legacy inline admin panels are retired. Any old message still carrying an
    // "mba|" button opens the bottom-button editor instead of an inline keyboard.
    if (typeof callback.data === "string" && callback.data.startsWith("mba|")) {
      await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: "لوحة القوائم القديمة أُلغيت — استخدم /menuadmin (أزرار أسفل الشاشة).", show_alert: true }).catch(() => null);
      if (callback.message?.chat?.id) await studio.handleCommand(env, callback.message.chat.id, String(callback.from?.id ?? ""));
      return;
    }
    if (typeof callback.data === "string" && callback.data.startsWith("mb|")) {
      const mbParts = String(callback.data ?? "").split("|");
      if (mbParts[1] === "open") {
        await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
        // No inline, ever (user 2026-11-13): opening a menu from an old
        // inline button shows it as a reply keyboard, like a text tap.
        await openReplyMenu(env, callback.message?.chat?.id, callback.from?.id, mbParts[2] ?? "");
      } else if (mbParts[1] === "root") {
        await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
        await sendRootMenus(env, callback.message?.chat?.id, callback.from?.id);
      } else {
        await handleMenuButton(env, callback);
      }
      return;
    }
    // v2: all new-feature callbacks start with nf| (quiz v2, lessons,
    // help/language, voice settings, share fallback).
    if (typeof callback.data === "string" && callback.data.startsWith("nf|")) {
      await handleNewFeaturesCallback(env, callback);
      return;
    }
    if (callback.data === "noop") {
      await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
      return;
    }
    // Word-card buttons carry the user's original search message id as a
    // `~r<id>` suffix (a callback query carries no user message id of its
    // own). Strip it once here for the word-card handlers below; buttons
    // sent before the suffix existed have none and keep working, they
    // just don't react. Handlers above this point never see the suffix.
    const { data: callbackData, reactMessageId } = splitReactId(callback.data);
    // Acknowledge the tap in the background so the answer is not delayed by a round trip.
    await inBackground(ctx, telegram(env, "answerCallbackQuery", { callback_query_id: callback.id }));
    const kbAction = /^kb\|(.+)$/su.exec(callbackData ?? "");
    if (kbAction) {
      await handleKeyboardCallback(env, callback, kbAction[1], ctx, reactMessageId);
      return;
    }
    const chatForPick = callback.message?.chat?.id;
    const voiceDelete = /^vd\|(\d+|x)$/u.exec(callback.data ?? "");
    if (voiceDelete) {
      await finishDeleteVoice(env, callback, voiceDelete[1]);
      return;
    }
    const voiceDeleteBatch = /^vdb\|(yes|no)$/u.exec(callback.data ?? "");
    if (voiceDeleteBatch) {
      await finishDeleteBatch(env, callback, voiceDeleteBatch[1]);
      return;
    }
    const voicePick = /^vr\|(\d+)$/u.exec(callback.data ?? "");
    if (voicePick) {
      if (chatForPick && isAdmin(env, callback.from?.id)) {
        const admin = await getUser(env, callback.from.id);
        await selectVoiceWord(env, chatForPick, callback.from.id, admin ?? {}, Number(voicePick[1]));
      }
      return;
    }
    const chainPick = /^x\|(\d{1,3})\|(.+)$/su.exec(callbackData ?? "");
    if (chainPick) {
      const chainQuery = chainPick[2];
      const normalizedChainQuery = normalize(chainQuery);
      const kind = await detectScriptKind(env, normalizedChainQuery);
      const chain = await exactChain(env, kind, normalizedChainQuery);
      const step = Number(chainPick[1]);
      if (chatForPick && chain[step]) {
        // Every result in the chain sends its voice (recorded if present, else TTS fallback),
        // exactly like the first result. ARABIC_LETTER.test() here wrongly silenced non-Arabic queries.
        await inBackground(ctx, sendOption(env, chatForPick, chain, chain[0].index, step, undefined, chainCallback(chainQuery), chainQuery, true, undefined, reactMessageId));
      }
      return;
    }
    const wordPick = /^w\|(.+)$/su.exec(callbackData ?? "");
    if (wordPick) {
      if (chatForPick) {
        let key = wordPick[1];
        const kind = await detectScriptKind(env, key);
        let chain = await exactChain(env, kind, key);
        if (!chain.length) {
          // The button text was cut to fit Telegram's limit: take the first word that starts with it.
          const [first] = await prefixWords(env, kind, key, 1);
          if (first) {
            key = first.key;
            chain = await exactChain(env, kind, key);
          }
        }
        if (chain.length) {
          await inBackground(ctx, sendOption(env, chatForPick, chain, chain[0].index, 0, undefined, chainCallback(key), key, true, undefined, reactMessageId));
        }
      }
      return;
    }
    const nextMeaning = /^n\|(\d{1,6})\|(\d{1,3})\|(\d{1,3})$/u.exec(callbackData ?? "");
    if (nextMeaning) {
      if (callback.message?.chat?.id) {
        await inBackground(ctx, sendMeaningStep(env, callback.message.chat.id, Number(nextMeaning[1]), Number(nextMeaning[2]), Number(nextMeaning[3]), reactMessageId));
      }
      return;
    }
    // Buttons already sitting in old chats (m|...) still work: show that meaning, then follow the fixed list.
    const meaningPick = /^m\|(\d{1,6})\|(\d{1,6})\|(\d{1,3})$/u.exec(callbackData ?? "");
    if (meaningPick) {
      if (callback.message?.chat?.id) {
        await inBackground(ctx, sendRecord(env, callback.message.chat.id, Number(meaningPick[2]), Number(meaningPick[3]), callback.message.date, reactMessageId));
      }
      return;
    }
    const pick = /^s\|(\d{1,6})(?:\|(\d{1,3}))?(?:\|(.+))?$/su.exec(callbackData ?? "");
    if (pick) {
      if (callback.message?.chat?.id) {
        await inBackground(ctx, sendRecord(env, callback.message.chat.id, Number(pick[1]), pick[2] === undefined ? -1 : Number(pick[2]), pick[3] ?? "", reactMessageId));
      }
      return;
    }
    const match = /^p\|(\d{1,6})\|(.+)$/su.exec(callbackData ?? "");
    if (!match || !callback.message?.chat?.id || !callback.message?.message_id) return;
    await inBackground(ctx, sendSearch(env, callback.message.chat.id, match[2], Number(match[1]), callback.message.message_id, ctx, reactMessageId));
    return;
  }

  // Oral quiz: a quiz-poll vote arrives as poll_answer (no message). Only
  // the quiz consumes it; any other poll_answer is ignored silently.
  if (update.poll_answer) {
    if (await handleSurveyPollAnswer(env, update.poll_answer)) return;
    await handleOralQuizPollAnswer(env, update.poll_answer);
    return;
  }

  const message = update.message;
  if (!message?.chat?.id) return;
  let text = String(message.text ?? "").trim();
  // Block execution of admin-hidden buttons/commands if the user types them
  // manually (the central telegram() filter only hides them visually).
  if (!isAdmin(env, message.from?.id ?? message.chat.id)) {
    try {
      const hiddenUi = await getHiddenUi(env, storeCall);
      if (isHiddenReplyText(text, hiddenUi) || isHiddenCommandText(text, hiddenUi)) {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "عذراً، هذا الخيار غير متاح حالياً." });
        return;
      }
    } catch { /* never block normal messages because of visibility filtering */ }
  }
  if (text === "📞 تواصل مع الإدارة") text = "/contact";
  else if (text === "🎲 كلمة عشوائية") text = "/random";
  const userId = message.from?.id ?? message.chat.id;
  const isPrivate = (message.chat.type ?? "private") === "private";
  // Pro feature: per-user rate limit (sliding window). Admins get a higher limit.
  const rateMax = await customRateLimit(env);
  const rate = checkRateLimit(userId, isAdmin(env, userId), rateMax);
  if (!rate.allowed) {
    markSpamSuspect(userId);
    if (rate.shouldWarn) {
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `⏳ أرسلت طلبات كثيرة جدًا (${rate.count} من ${rate.max} خلال ${RATE_LIMIT_WINDOW_MS / 1000} ثوانٍ). ابتهد قليلًا ثم عاود المحاولة.` });
    }
    return;
  }
  if (text) trackUsage(text.startsWith("/") ? "command" : "search", text.startsWith("/") ? undefined : text);
  // Track this update's activity FIRST so the flushes below persist it in
  // the same update (the old order flushed before tracking, so the current
  // search only reached the DO on the NEXT update — and a crash in between
  // lost it).
  const isSearchText = text && !text.startsWith("/");
  if (isPrivate && !isAdmin(env, userId)) trackConvMessage(userId, displayName(message.from), message);
  if (isSearchText) trackSearchHistory(userId, text);
  if (isSearchText) pushRecentSearch(userId, displayName(message.from), text);
  const gamifyNow = isSearchText && (await gamifyOn(env));
  if (gamifyNow) trackGamify(userId, displayName(message.from));
  inBackground(ctx, flushAnalyticsSnapshot(env));
  inBackground(ctx, flushAuditLog(env));
  inBackground(ctx, refreshExtraAdmins(env));
  inBackground(ctx, flushErrorLog(env));
  inBackground(ctx, flushUserHistory(env));
  // Live monitor: log every incoming private message from a non-admin
  // (text, commands, media + captions) and, when the live toggle is on,
  // forward it to the admins as it arrives, with a quick-reply button.
  if (isPrivate && !isAdmin(env, userId)) {
    inBackground(ctx, flushConvLog(env));
    if (await liveMonitorOn(env)) inBackground(ctx, forwardLiveMessage(env, message, userId, displayName(message.from)));
  }
  if (gamifyNow) inBackground(ctx, flushGamify(env));
  // Register the user BEFORE any banned/whitelist/maintenance early-return, so their id is
  // always recorded in the user store and pushed to the sheet — even during maintenance.
  const registerPromise = registerOnFirstContact(env, message, userId, ctx);
  // Admin feature: banned users get no response; maintenance mode blocks non-admins.
  // Batch 4: whitelist mode, custom ban/maintenance messages, slow mode.
  const [banned, maint, wlMode, wlList, banMsg, maintMsg, slowCfg] = await Promise.all([
    isBanned(env, userId), maintenanceOn(env), whitelistModeOn(env), whitelistUsers(env),
    customBanMessage(env), customMaintenanceMessage(env), slowModeConfig(env),
  ]);
  if (banned) {
    await registerPromise.catch(() => null);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: banMsg || "🚫 تم حظرك من استخدام البوت. إذا كنت تعتقد أن ذلك خطأ، تواصل مع المشرف." });
    return;
  }
  const adminNow = isAdmin(env, userId);
  // Batch 6: hard lockdown — non-admins are blocked entirely until lifted.
  if (!adminNow) {
    try {
      const ld = await cachedDoGet(env, "lockdown", lockdownCache, null, SAFETY_CACHE_TTL);
      if (ld?.on) { await registerPromise.catch(() => null); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: String(ld.msg || "🔒 البوت متوقف حاليًا بشكل كامل (Lockdown). سيعود قريبًا.").slice(0, 500) }); return; }
    } catch { /* lockdown unavailable — fall through */ }
  }
  if (!adminNow && wlMode && !wlList.includes(String(userId))) {
    await registerPromise.catch(() => null);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔒 البوت في وضع القائمة البيضاء حاليًا. فقط المستخدمون المصرح لهم يمكنهم الاستخدام." });
    return;
  }
  if (!adminNow && maint) {
    const regUser = await registerPromise.catch(() => undefined);
    // During maintenance, allow /start, commands and the name-registration flow; only block
    // actual dictionary lookups (plain text search or voice) so users are still fully registered.
    const awaitingName = regUser?.awaitingName === true || regUser?.awaitingContact === true;
    const isSearchAttempt = (text && !text.startsWith("/") && !awaitingName) || Boolean(message.voice || message.audio);
    if (isSearchAttempt) {
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: maintMsg || "🔧 البوت حاليًا تحت الصيانة نظراً للاضافة الكبيرة القادمة، وسيتم تنبيهك عند الاتاحة الكاملة، شكرًا لتفهمك." });
      return;
    }
    // commands (/start, /contact, ...) and the registration name-entry proceed normally.
  }
  // Batch 4 slow mode: global cooldown between searches for non-admins.
  if (!adminNow && slowCfg.on && text && !text.startsWith("/") && message.chat.type === "private") {
    const last = lastUserSearchAt.get(String(userId)) ?? 0;
    const wait = slowCfg.seconds * 1000 - (Date.now() - last);
    if (wait > 0) { await registerPromise.catch(() => null); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `⏳ الوضع البطيء مفعّل. انتظر ${Math.ceil(wait / 1000)} ثانية قبل البحث التالي.` }); return; }
    lastUserSearchAt.set(String(userId), Date.now());
  }
  // Batch 6: verification gate — unverified users must press a button before searching.
  if (!adminNow && text && !text.startsWith("/")) {
    try {
      const vg = await cachedDoGet(env, "verifygate", verifyGateCache, null, SAFETY_CACHE_TTL);
      if (vg?.on) {
        const regUser = known ?? await getUser(env, userId);
        if (!regUser?.verified) {
          await registerPromise.catch(() => null);
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔐 للبحث في القاموس، أكد أنك لست روبوتًا بالضغط على الزر أدناه.", reply_markup: { inline_keyboard: [[{ text: "✅ أنا لست روبوت", callback_data: "pa2|verify" }]] } });
          return;
        }
      }
    } catch { /* gate unavailable — fall through */ }
  }
  // Batch 3: notify admins of group joins/leaves, then let the daily features tick.
  if (["group", "supergroup"].includes(message.chat.type) && (message.new_chat_members || message.left_chat_member)) {
    await notifyGroupMembershipChange(env, message);
    return;
  }
  inBackground(ctx, maybeAlertUsage(env));
  // Scheduled admin messages are delivered on the first activity after their due time (no cron needed).
  // Request budget: this used to read the schedule list from the DO on every
  // single update; checking once a minute keeps delivery within a minute of the
  // due time while removing one DO request from almost every update.
  if (Date.now() - lastScheduleCheckAt > 60000) {
    lastScheduleCheckAt = Date.now();
    inBackground(ctx, adminExtras.processSchedules(env));
  }
  // Auto jobs: scheduled maintenance, daily digest, auto backup, sync watcher (one check per minute).
  inBackground(ctx, adminExtras2.tick(env));
  inBackground(ctx, adminPro.tick(env));
  inBackground(ctx, autoWordOfTheDay(env, message.chat.id, ctx));
  // Batch 5: MOTD (رسالة اليوم) once per day on /start for regular users.
  if (!isAdmin(env, userId) && (text === "/start" || text.startsWith("/start "))) inBackground(ctx, maybeSendMotd(env, message.chat.id, userId));
  // Batch 5: search aliases — an alias redirects straight to its target search.
  if (!isAdmin(env, userId) && text && !text.startsWith("/")) {
    const replies = await (featureEnabled(env, "autoreply") ? autoReplies(env) : Promise.resolve([]));
    const normalizedText = normalize(text);
    const hit = replies.find((r) => { const t = normalize(r.trigger); return t && (normalizedText === t || normalizedText.startsWith(`${t} `)); });
    if (hit) { await registerPromise.catch(() => null); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: String(hit.reply).slice(0, 3000) }); return; }
    const aliasTarget = (await aliasList(env))[normalizedText];
    if (aliasTarget) { await registerPromise.catch(() => null); await sendSearch(env, message.chat.id, aliasTarget, 0, undefined, ctx, message.message_id); return; }
    const limit = await dailySearchLimit(env);
    if (limit) {
      const used = bumpSearchCount(userId);
      if (used > limit) { await registerPromise.catch(() => null); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `⏳ وصلت إلى الحد اليومي للبحث (${limit} بحثًا). حاول غدًا أو تواصل مع المشرف عبر /contact.` }); return; }
    }
  }
  if (text === "/" || text === "/start" || text.startsWith("/start ") || text === "/admin") inBackground(ctx, ensureCommandMenu(env, userId));
  const cachedRegistration = registeredCache.get(userId);
  const cacheIsFresh = cachedRegistration && Date.now() - cachedRegistration.at < REGISTERED_CACHE_MS;
  const canPrepareSearch = isPrivate && !isAdmin(env, userId) && env.USERS && text && !text.startsWith("/") &&
    !message.voice && !message.audio && text !== "⌨️ الكيبورد القبطي" && text !== "/keyboard" && text !== "/k" && !cacheIsFresh;
  // Search-index work can overlap the DO registration round trip, but its returned plan has no Telegram side effects.
  const searchPlanPromise = canPrepareSearch
    ? prepareSearch(env, message.chat.id, text, 0, undefined, ctx, message.message_id).catch((error) => {
      console.error("Parallel search preparation failed", error instanceof Error ? error.message : "unknown error");
      return null;
    })
    : null;
  let known = await registerPromise;
  // Brand-new user, very first message: the welcome how-to voice goes
  // FIRST, then the how-to video, before the name prompt / /start welcome
  // / FAQ / search below.
  // (Banned / lockdown / whitelist / maintenance early-returns above keep
  // the brand-new entry, so the voice is sent on the first served message
  // instead — never to a blocked user.)
  known = (await maybeSendWelcomeVoice(env, message.chat.id, userId, known)) ?? known;
  if (text === "⌨️ الكيبورد القبطي" || text === "/keyboard" || text === "/kbd" || text === "/k") {
    await openCopticKeyboard(env, message.chat.id, message.message_id);
    return;
  }
  if (isAdmin(env, userId) && ["group", "supergroup"].includes(message.chat.type)
      && /^\/setarchive(?:@[^\s]+)?\s+here$/u.test(text)) {
    await setArchiveChat(env, message, "here");
    return;
  }
  // admin-pro: أوامر عامة + محادثة الدعم النصية المتصلة (handle يرجع false بسرعة لغير المعالج فلا يكسر البحث العادي)
  // ---- reply-keyboard menus (no inline keyboards anywhere) ----------------
  // The admin studio consumes its own panel taps and typed steps; every user's
  // tap on a menu button arrives here as plain text and is answered as a real
  // message. This runs before adminPro/search so a button label is never
  // mistaken for a dictionary query.
  if (isPrivate && text && text === "/cancel") {
    const st = isAdmin(env, userId) ? await studio.readUser(env, userId) : null;
    if (st?.menuStudio) {
      await studio.writeState(env, userId, null);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إلغاء العملية الحالية.", reply_markup: { remove_keyboard: true } });
      return;
    }
  }
  if (isPrivate && isAdmin(env, userId) && (message.photo || message.video || message.audio || message.document)
    && await studio.handleMedia(env, message.chat.id, userId, message)) return;
  if (isPrivate && text && !text.startsWith("/")) {
    if (isAdmin(env, userId) && await studio.handleText(env, message.chat.id, userId, text)) return;
    // Lesson nav keyboard (no inline, user 2026-11-13): tapping "⏮ السابق"
    // or "التالي ⏭" on the small reply keyboard under a lesson opens the
    // sibling of the last lesson this user opened. Tapping it leaves any
    // cert/get-code flow, like tapping any other menu button.
    if (text === "⏮ السابق" || text === "التالي ⏭") {
      const navUser = await getUser(env, userId);
      if (navUser?.certAwaiting || navUser?.faqCertLevel || navUser?.faqLearnLevel || navUser?.getcodeStep || navUser?.getcodeScreenshotAwaiting || navUser?.copticNameAwaiting || navUser?.translateAwaiting || navUser?.oralQuiz || navUser?.oralQuizBuild || navUser?.oralQuizEdit) await saveUser(env, userId, { ...navUser, certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, copticNameAwaiting: undefined, translateAwaiting: undefined, oralQuiz: undefined, oralQuizBuild: undefined, oralQuizEdit: undefined });
      const level = LEARN_LEVELS.find((l) => l.lessons.some((x) => x.id === navUser?.lastLessonId));
      const idx = level ? level.lessons.findIndex((x) => x.id === navUser?.lastLessonId) : -1;
      const sibling = idx >= 0 ? level.lessons[idx + (text === "التالي ⏭" ? 1 : -1)] : null;
      if (sibling) { await sendLearnLesson(env, message.chat.id, userId, sibling.id, message.message_id); return; }
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: text === "التالي ⏭" ? "⏭ ده آخر درس في المستوى." : "⏮ ده أول درس في المستوى." });
      return;
    }
    // Oral quiz (اختبار الشفوي): "🎙 اختبار الشفوي" under a lesson with
    // quiz data starts the quiz for that lesson. Open to all students
    // (30 Nov 2026, user order) — the one-attempt gate still applies.
    if (text === ORAL_QUIZ_BUTTON) {
      const quizUser = await getUser(env, userId);
      const lesson = findOralLesson(quizUser?.lastLessonId);
      if (!lesson || !(await quizHasData((payload) => storeCall(env, payload), lesson.id))) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: ORAL_QUIZ_NO_LESSON_TEXT }); return; }
      await startOralQuiz(env, message.chat.id, userId, lesson.id);
      return;
    }
    // Oral-quiz builder (/addquiz): the admin's own text steps — lesson
    // pick, word text, correct pick, more/done. Only while a build is
    // open; a non-admin with a stale build state is dropped silently.
    // (Voice steps are intercepted in the voice block below, before the
    // quiz voice block — a voice is never text.)
    {
      const buildUser = await getUser(env, userId);
      const build = buildUser?.oralQuizBuild;
      if (build?.step) {
        if (!isAdmin(env, userId)) { await saveUser(env, userId, { ...buildUser, oralQuizBuild: undefined, oralQuizEdit: undefined }); return; }
        if (build.step === "lesson") {
          const option = oralQuizLessonOptions().find((o) => o.label === text);
          if (!option) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "اختار درس من الأزرار. (/cancel للإلغاء)" }); return; }
          const data = await loadQuizData((payload) => storeCall(env, payload), option.id);
          await saveUser(env, userId, { ...buildUser, oralQuizBuild: { ...build, step: "word", lessonId: option.id, word: null, wordId: null, audioKey: null } });
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: buildWordPromptText(option.label, data?.words?.length ?? 0) });
          return;
        }
        if (build.step === "word") {
          const word = String(text ?? "").trim().slice(0, 40);
          if (!word) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "ابعت الكلمة بالقبطي. (/cancel للإلغاء)" }); return; }
          const wordId = `w${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
          await saveUser(env, userId, { ...buildUser, oralQuizBuild: { ...build, step: "voice", word, wordId, audioKey: null } });
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: buildVoicePromptText(word) });
          return;
        }
        if (build.step === "correct") {
          const correctPos = ORAL_QUIZ_POLL_OPTIONS.indexOf(text);
          if (correctPos < 0) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "دوس على الصح من الأزرار: الأولى أو التانية أو التالتة. (/cancel للإلغاء)" }); return; }
          const record = await appendQuizWord((payload) => storeCall(env, payload), build.lessonId, oralLessonTitle(build.lessonId), build.word, build.wordId, build.audioKey, correctPos);
          await saveUser(env, userId, { ...buildUser, oralQuizBuild: { ...build, step: "more", word: null, wordId: null, audioKey: null } });
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: buildSavedText(build.word, oralLessonTitle(build.lessonId), record.words.length), reply_markup: buildMoreKeyboard() });
          return;
        }
        if (build.step === "more") {
          if (text === ORAL_QUIZ_BUILD_MORE_BUTTON) {
            await saveUser(env, userId, { ...buildUser, oralQuizBuild: { ...build, step: "word", word: null, wordId: null, audioKey: null } });
            await telegram(env, "sendMessage", { chat_id: message.chat.id, text: buildWordPromptText(oralLessonTitle(build.lessonId)) });
            return;
          }
          if (text === ORAL_QUIZ_BUILD_DONE_BUTTON) {
            const data = await loadQuizData((payload) => storeCall(env, payload), build.lessonId);
            await saveUser(env, userId, { ...buildUser, oralQuizBuild: undefined, oralQuizEdit: undefined });
            await telegram(env, "sendMessage", { chat_id: message.chat.id, text: buildDoneText(oralLessonTitle(build.lessonId), data?.words?.length ?? 0) });
            return;
          }
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "دوس «➕ كلمة تانية» أو «✅ خلصت». (/cancel للإلغاء)" });
          return;
        }
        // The voice step waits for a voice message, not text — remind the
        // admin what is expected and keep the wait open.
        if (ORAL_QUIZ_BUILD_VOICE_STEPS.includes(build.step)) {
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: buildVoicePromptText(build.word) });
          return;
        }
      }
    }
    // Oral-quiz editor (/editquiz): the admin's own text steps — lesson
    // pick, word pick, action (replace / delete), slot pick, delete
    // confirm. Only while an edit is open; a non-admin with a stale
    // edit state is dropped silently.
    {
      const editUser = await getUser(env, userId);
      const edit = editUser?.oralQuizEdit;
      if (edit?.step) {
        if (!isAdmin(env, userId)) { await saveUser(env, userId, { ...editUser, oralQuizEdit: undefined }); return; }
        const store = (payload) => storeCall(env, payload);
        if (edit.step === "lesson") {
          const options = [];
          for (const option of oralQuizLessonOptions()) {
            if (await quizHasData(store, option.id)) options.push(option);
          }
          const option = options.find((o) => o.label === text);
          if (!option) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "اختار درس من الأزرار. (/cancel للإلغاء)" }); return; }
          const lesson = await loadQuizLesson(store, option.id);
          await saveUser(env, userId, { ...editUser, oralQuizEdit: { ...edit, step: "word", lessonId: option.id, lessonTitle: lesson.lessonTitle, wordId: null, word: null, correctSlot: null } });
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✏️ درس «${lesson.lessonTitle}» — اختار الكلمة:`, reply_markup: buildWordPickerKeyboard(lesson.words) });
          return;
        }
        if (edit.step === "word") {
          if (text === ORAL_QUIZ_EDIT_DONE_BUTTON) {
            const record = await loadQuizData(store, edit.lessonId);
            await saveUser(env, userId, { ...editUser, oralQuizEdit: undefined });
            await telegram(env, "sendMessage", { chat_id: message.chat.id, text: editDoneText(edit.lessonTitle, record?.words?.length ?? 0) });
            return;
          }
          // Resolve the word through the materialized record (not the
          // loaded lesson): the id in state always matches the record
          // the voice/delete steps load later.
          const record = await materializeQuizRecord(store, edit.lessonId);
          const word = record?.words?.find((w) => w.word === text);
          if (!word) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "اختار كلمة من الأزرار. (/cancel للإلغاء)" }); return; }
          await saveUser(env, userId, { ...editUser, oralQuizEdit: { ...edit, step: "action", wordId: word.wordId, word: word.word, correctSlot: word.correctSlot } });
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✏️ كلمة ${word.word} — عايز تعمل إيه؟`, reply_markup: buildEditActionKeyboard() });
          return;
        }
        if (edit.step === "action") {
          if (text === ORAL_QUIZ_EDIT_REPLACE_BUTTON) {
            await saveUser(env, userId, { ...editUser, oralQuizEdit: { ...edit, step: "voice" } });
            await telegram(env, "sendMessage", { chat_id: message.chat.id, text: editReplacePromptText(edit.word) });
            return;
          }
          if (text === ORAL_QUIZ_EDIT_CHANGE_CORRECT_BUTTON) {
            await saveUser(env, userId, { ...editUser, oralQuizEdit: { ...edit, step: "correct" } });
            await telegram(env, "sendMessage", { chat_id: message.chat.id, text: editCorrectPromptText(edit.word), reply_markup: buildCorrectPickerKeyboard() });
            return;
          }
          if (text === ORAL_QUIZ_EDIT_DELETE_BUTTON) {
            await saveUser(env, userId, { ...editUser, oralQuizEdit: { ...edit, step: "confirm" } });
            await telegram(env, "sendMessage", { chat_id: message.chat.id, text: editDeleteConfirmText(edit.word, edit.lessonTitle), reply_markup: { keyboard: [[{ text: ORAL_QUIZ_EDIT_CONFIRM_DELETE_BUTTON }], [{ text: ORAL_QUIZ_EDIT_KEEP_BUTTON }]], resize_keyboard: true } });
            return;
          }
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "اختار من الأزرار: بدّل الفويس أو غيّر رقم الصح أو احذف الكلمة. (/cancel للإلغاء)" });
          return;
        }
        if (edit.step === "correct") {
          const correctSlot = ORAL_QUIZ_POLL_OPTIONS.indexOf(text);
          if (correctSlot < 0 || correctSlot > 2) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "اختار الرقم الصح من الأزرار: الأولى أو التانية أو التالتة. (/cancel للإلغاء)" }); return; }
          const record = await materializeQuizRecord(store, edit.lessonId);
          const target = record?.words?.find((w) => w.wordId === edit.wordId);
          if (record && target) {
            record.words = record.words.map((w) => (w.wordId === edit.wordId ? { ...w, correctSlot } : w));
            await saveQuizData(store, edit.lessonId, record);
          }
          await saveUser(env, userId, { ...editUser, oralQuizEdit: { ...edit, step: "word", wordId: null, word: null, correctSlot: null } });
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: editCorrectChangedText(edit.word, correctSlot, edit.lessonTitle), reply_markup: buildWordPickerKeyboard(record?.words ?? []) });
          return;
        }
        if (edit.step === "confirm") {
          if (text === ORAL_QUIZ_EDIT_CONFIRM_DELETE_BUTTON) {
            const record = await materializeQuizRecord(store, edit.lessonId);
            const target = record?.words?.find((w) => w.wordId === edit.wordId);
            if (record && target) {
              // Delete the word's single DO audio key.
              if (target.audio) await deleteQuizAudio(store, target.audio);
              record.words = record.words.filter((w) => w.wordId !== edit.wordId);
              await saveQuizData(store, edit.lessonId, record);
            }
            const remaining = record?.words?.length ?? 0;
            await saveUser(env, userId, { ...editUser, oralQuizEdit: { ...edit, step: "word", wordId: null, word: null, correctSlot: null } });
            await telegram(env, "sendMessage", { chat_id: message.chat.id, text: editDeletedText(edit.word, edit.lessonTitle, remaining), reply_markup: buildWordPickerKeyboard(record?.words ?? []) });
            return;
          }
          if (text === ORAL_QUIZ_EDIT_KEEP_BUTTON) {
            await saveUser(env, userId, { ...editUser, oralQuizEdit: { ...edit, step: "action" } });
            await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✏️ كلمة ${edit.word} — عايز تعمل إيه؟`, reply_markup: buildEditActionKeyboard() });
            return;
          }
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "دوس «✅ احذفها» للتأكيد أو «❌ إلغاء». (/cancel للإلغاء)" });
          return;
        }
        // The voice step waits for a voice message, not text — remind
        // the admin what is expected and keep the wait open.
        if (edit.step === "voice") {
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: editReplacePromptText(edit.word) });
          return;
        }
      }
    }
    // Lesson items on demand (user 2026-11-28): the lesson tap sends
    // only the video; "🗣 الشفوي" sends the lesson's oral-paper photo,
    // "📝 الامتحان الإلكتروني" sends its exam link, "🖼 ملخص الدرس"
    // sends its summary photo and "📝 التدريب" sends its exercise
    // text — each with the lesson keyboard re-attached. All resolve
    // the lesson from lastLessonId. Like other lesson taps they leave
    // cert/get-code/name/translate waits. The four labels are matched by
    // exact full string, so "📝 التدريب" never collides with
    // "📝 الامتحان الإلكتروني".
    if (text === LESSON_ORAL_BUTTON || text === LESSON_EXAM_BUTTON || text === LESSON_SUMMARY_BUTTON || text === LESSON_EXERCISE_BUTTON) {
      const itemUser = await getUser(env, userId);
      const lesson = findLearnLesson(itemUser?.lastLessonId);
      if (!lesson) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "افتح درس الأول من القائمة، وبعدين اضغط الزر." }); return; }
      if (itemUser?.certAwaiting || itemUser?.faqCertLevel || itemUser?.faqLearnLevel || itemUser?.getcodeStep || itemUser?.getcodeScreenshotAwaiting || itemUser?.copticNameAwaiting || itemUser?.translateAwaiting) await saveUser(env, userId, { ...itemUser, certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, copticNameAwaiting: undefined, translateAwaiting: undefined });
      const { lessonKeyboard: attachKeyboard } = await lessonKeyboards(env, userId, lesson);
      if (text === LESSON_ORAL_BUTTON) {
        if (!lessonHasOral(lesson)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: ORAL_LESSON_HAS_NO_ORAL_TEXT, reply_markup: attachKeyboard }); return; }
        const state = await loadImportState(env);
        const entry = state.items[learnItemKey(lesson.id, "oral")];
        if (entry?.status !== "done" || !entry.fileId) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ ورقة الشفوي لسه مش جاهزة — جرّب لاحقًا.", reply_markup: attachKeyboard }); return; }
        await sendLessonPlanStep(env, message.chat.id, userId, { kind: "photo", fileId: entry.fileId, caption: lesson.title }, attachKeyboard);
        return;
      }
      if (text === LESSON_SUMMARY_BUTTON) {
        if (!lesson.items.some((item) => item?.key === "summary")) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "الدرس ده مفيهوش ملخص.", reply_markup: attachKeyboard }); return; }
        const state = await loadImportState(env);
        const entry = state.items[learnItemKey(lesson.id, "summary")];
        if (entry?.status !== "done" || !entry.fileId) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ ملخص الدرس لسه مش جاهز — جرّب لاحقًا.", reply_markup: attachKeyboard }); return; }
        await sendLessonPlanStep(env, message.chat.id, userId, { kind: "photo", fileId: entry.fileId, caption: lesson.title }, attachKeyboard);
        return;
      }
      if (text === LESSON_EXERCISE_BUTTON) {
        const exerciseItem = lesson.items.find((item) => item?.key === "exercise");
        if (!exerciseItem || !String(exerciseItem.text ?? "").trim()) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "الدرس ده مفيهوش تدريب.", reply_markup: attachKeyboard }); return; }
        await sendLessonPlanStep(env, message.chat.id, userId, { kind: "text", text: String(exerciseItem.text) }, attachKeyboard);
        return;
      }
      const examItem = lesson.items.find((item) => item?.key === "exam");
      if (!examItem || !String(examItem.url ?? "").trim()) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "الدرس ده مفيهوش امتحان إلكتروني.", reply_markup: attachKeyboard }); return; }
      await sendLessonPlanStep(env, message.chat.id, userId, { kind: "url", url: String(examItem.url).trim(), label: cleanButtonLabel(examItem.label) || LESSON_EXAM_BUTTON }, attachKeyboard);
      return;
    }
    // "🔙 رجوع" from an open lesson goes back to the LEVEL menu (the
    // lesson list) — user 2026-11-28. Without this the tap would resolve
    // to the level menu's own "🔙 رجوع" button (a /menu command) and land
    // on the level picker instead — that is what Back did before this
    // change, verified by webhook test 2026-11-28. The intercept fires
    // only while a lesson is open (lastLessonId set and the nav still on
    // that lesson's level menu); lastLessonId is dropped, so a second
    // "🔙 رجوع" inside the level menu keeps its old meaning (the level
    // picker). The flows are left, like any other menu tap.
    if (text === "🔙 رجوع") {
      const backUser = await getUser(env, userId);
      const backLesson = findLearnLesson(backUser?.lastLessonId);
      const backLevel = backLesson ? LEARN_LEVELS.find((l) => l.lessons.some((x) => x.id === backLesson.id)) : null;
      if (backLesson && backLevel && (await menuNavOf(env, userId, known)) === backLevel.id) {
        if (backUser?.certAwaiting || backUser?.faqCertLevel || backUser?.faqLearnLevel || backUser?.getcodeStep || backUser?.getcodeScreenshotAwaiting || backUser?.copticNameAwaiting || backUser?.translateAwaiting) await saveUser(env, userId, { ...backUser, certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, copticNameAwaiting: undefined, translateAwaiting: undefined, lastLessonId: undefined });
        else await saveUser(env, userId, { ...backUser, lastLessonId: undefined });
        await openReplyMenu(env, message.chat.id, userId, backLevel.id);
        return;
      }
    }
    const chatMenus = await loadMenus(env);
    const navId = await menuNavOf(env, userId, known);
    const isRootLabel = rootMenus(chatMenus).some((m) => String(m.title).trim() === text);
    if (navId || isRootLabel || (isAdmin(env, userId) && text === STUDIO_HOME_LABEL)) {
      const hit = resolveMenuLabel(chatMenus, text, { currentMenuId: navId, isAdmin: isAdmin(env, userId) });
      if (hit && await followMenuHit(env, message.chat.id, userId, hit, message.message_id)) return;
    }
  }
  if (isPrivate && !isAdmin(env, userId)) { if (await adminPro.handle({ env, chatId: message.chat.id, userId, text, raw: text })) return; }
  if (isAdmin(env, userId) && isPrivate) {
    const admin = await getUser(env, userId);
    // 2FA gate: sensitive admin commands require a fresh verified session.
    const twofaGate = await security.require2fa(env, userId, text);
    if (twofaGate.blocked) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: twofaGate.text, parse_mode: "HTML" }); return; }
    // Extra admin pack (src/admin-extra.js). Unknown commands fall through to the handlers below.
    if (await adminExtras.handle({ env, chatId: message.chat.id, userId, text, raw: text })) return;
    if (await adminExtras2.handle({ env, chatId: message.chat.id, userId, text, raw: text })) return;
    if (await adminPro.handle({ env, chatId: message.chat.id, userId, text, raw: text })) return;
    // admin-suite: اللوحة الاحترافية (رسائل خاصة بالأدمن فقط)
    if (await adminSuite.handle({ env, chatId: message.chat.id, userId, text, raw: text })) return;
    if (await security.handleAdmin({ env, chatId: message.chat.id, userId, text })) return;
    if (await proAdmin2.handle({ env, chatId: message.chat.id, userId, text, message })) return;
    if (text === "/cancel" && (admin?.bc || admin?.surveyFlow)) {
      const wasSurvey = Boolean(admin?.surveyFlow) && !admin?.bc;
      await saveUser(env, userId, { ...admin, bc: undefined, surveyFlow: undefined });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: wasSurvey ? "تم إلغاء الاستبيان." : "تم إلغاء الإرسال الجماعي." });
      return;
    }
    if (text === "/broadcast") {
      await beginBroadcast(env, message.chat.id, userId, admin ?? {});
      return;
    }
    if (text === "/poll" || text.startsWith("/poll ")) {
      await beginSurvey(env, message.chat.id, userId, admin ?? {}, text.slice("/poll".length).trim());
      return;
    }
    if (text === "/pollresults") {
      await sendSurveyResults(env, message.chat.id);
      return;
    }
    if (text === "/pollclose") {
      await closeSurvey(env, message.chat.id, ctx);
      return;
    }
    if (admin?.surveyFlow && text && !text.startsWith("/")) {
      if (await handleSurveyFlowText(env, message, userId, admin, text)) return;
    }
    if (text === "/schedule") {
      await beginSchedule(env, message.chat.id, userId, admin ?? {});
      return;
    }
    if (text === "/schedules") {
      await sendScheduledList(env, message.chat.id);
      return;
    }
    if (text === "/unschedule" || text.startsWith("/unschedule ")) {
      const arg = text.slice("/unschedule".length).trim().split(/\s+/u)[0] ?? "";
      if (!arg) {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /unschedule <المعرف>\n/schedules لعرض الرسائل المجدولة." });
        return;
      }
      await cancelScheduled(env, message.chat.id, arg);
      return;
    }
    if (text === "/drive") {
      await telegram(env, "sendMessage", {
        chat_id: message.chat.id,
        text: await driveStatusText(env),
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
      return;
    }
    if (text === "/syncdrive") {
      await inBackground(ctx, syncPendingVoices(env, message.chat.id, recorderInfo(message.from, admin, userId)));
      return;
    }
    if (text === "/admin" || text === "/dashboard") {
      await sendAdminDashboard(env, message.chat.id);
      return;
    }
    if (text === "/botinfo") {
      await sendBotInfo(env, message.chat.id);
      return;
    }
    if (text === "/usage") {
      await sendUsageReport(env, message.chat.id);
      return;
    }
    if (text === "/analytics") {
      await sendAnalyticsReport(env, message.chat.id);
      return;
    }
    if (text === "/auditlog") {
      await sendAuditLogReport(env, message.chat.id);
      return;
    }
    if (text === "/export" || text.startsWith("/export ")) {
      const arg = text.slice("/export".length).trim();
      if (arg === "users") await exportUsersCsv(env, message.chat.id);
      else await exportDictionary(env, message.chat.id);
      return;
    }
    if (text === "/backup") {
      await sendBackup(env, message.chat.id);
      return;
    }
    if (text === "/users" || text.startsWith("/users ")) {
      await sendUsersList(env, message.chat.id, text.slice("/users".length).trim());
      return;
    }
    if (text === "/ban" || text.startsWith("/ban ")) {
      const arg = text.slice("/ban".length).trim();
      const id = arg.split(/\s+/u)[0];
      if (!/^\d+$/u.test(id)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ الاستخدام: /ban <user_id> [سبب]" }); return; }
      await banUser(env, id, arg.slice(id.length).trim());
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `🚫 تم حظر المستخدم <code>${escapeHtml(id)}</code>.` });
      return;
    }
    if (text === "/unban" || text.startsWith("/unban ")) {
      const id = text.slice("/unban".length).trim();
      if (!/^\d+$/u.test(id)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ الاستخدام: /unban <user_id>" }); return; }
      await unbanUser(env, id);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم رفع الحظر عن المستخدم <code>${escapeHtml(id)}</code>.` });
      return;
    }
    if (text === "/userinfo" || text.startsWith("/userinfo ")) {
      await sendUserInfo(env, message.chat.id, text.slice("/userinfo".length).trim());
      return;
    }
    if (text === "/deleteword" || text.startsWith("/deleteword ")) {
      const word = text.slice("/deleteword".length).trim();
      if (word) { await beginDeleteWord(env, message.chat.id, userId, word); return; }
      await setAdminFlow(env, userId, { kind: "delete_find" });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🗑 أرسل الكلمة المراد حذفها من القاموس." });
      return;
    }
    if (text === "/dictstats") { await sendDictStats(env, message.chat.id); return; }
    if (text === "/maintenance" || text.startsWith("/maintenance ")) {
      const arg = text.slice("/maintenance".length).trim().toLowerCase();
      if (arg === "on") { await setMaintenance(env, true); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔧 تم تفعيل وضع الصيانة. المستخدمون العاديون سيرون رسالة الصيانة." }); }
      else if (arg === "off") { await setMaintenance(env, false); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إيقاف وضع الصيانة. البوت يعمل طبيعيًا." }); }
      else await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `الوضع الحالي: ${(await maintenanceOn(env)) ? "🔧 مفعّل" : "✅ متوقف"}\nالاستخدام: /maintenance on  أو  /maintenance off` });
      return;
    }
    if (text === "/editwelcome" || text.startsWith("/editwelcome ")) {
      const custom = text.slice("/editwelcome".length).trim();
      if (!custom) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /editwelcome النص الجديد. استخدم {name} ليظهر اسم المستخدم. /resetwelcome للنص الأصلي." }); return; }
      await setWelcomeCaption(env, custom);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم تحديث نص الترحيب:\n${escapeHtml(custom)}` });
      return;
    }
    if (text === "/resetwelcome") { await resetWelcomeCaption(env); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تمت إعادة نص الترحيب إلى الأصلي." }); return; }
    if (text === "/admins" || text.startsWith("/admins ")) {
      const parts = text.split(/\s+/u);
      const sub = parts[1] ?? "list";
      if (sub === "add" && /^\d+$/u.test(parts[2] ?? "")) { await addExtraAdmin(env, parts[2]); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ أُضيف الأدمن <code>${escapeHtml(parts[2])}</code>.` }); }
      else if (sub === "remove" && /^\d+$/u.test(parts[2] ?? "")) { if (parts[2] === DEFAULT_ADMIN_IDS) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ لا يمكن إزالة الأدمن الرئيسي الثابت." }); } else { await removeExtraAdmin(env, parts[2]); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ أُزيل الأدمن <code>${escapeHtml(parts[2])}</code>.` }); } }
      else await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `👥 الأدمن الحاليون: ${adminIds(env).map((id) => `<code>${escapeHtml(id)}</code>`).join(", ")}\nالاستخدام: /admins add &lt;id&gt;  |  /admins remove &lt;id&gt;`, parse_mode: "HTML" });
      return;
    }
    if (text === "/errors") { await sendErrorLogReport(env, message.chat.id); return; }
    if (text === "/duplicates") { await sendDuplicatesReport(env, message.chat.id); return; }
    if (text === "/preview" || text.startsWith("/preview ")) {
      const word = text.slice("/preview".length).trim();
      if (!word) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "👁 الاستخدام: /preview <كلمة> — تعرض الكلمة كما يراها المستخدم العادي." }); return; }
      await sendSearch(env, message.chat.id, word, 0, undefined, ctx);
      return;
    }
    if (text === "/resync") {
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔄 إعادة تحميل القاموس من GitHub raw…" });
      try { const r = await resyncDictionary(env); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تمت إعادة التحميل: ${r.count.toLocaleString("en-US")} سجل. تم مسح كاش فهرس البحث.` }); }
      catch (error) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `❌ فشل التحميل: ${error instanceof Error ? error.message : "unknown"}` }); }
      return;
    }
    if (text === "/suggestions") { await sendSuggestionsList(env, message.chat.id); return; }
    if (text === "/userhistory" || text.startsWith("/userhistory ")) {
      await sendUserHistoryReport(env, message.chat.id, text.slice("/userhistory".length).trim());
      return;
    }
    // ---- Batch 2 admin commands ----
    if (text === "/setbotname" || text.startsWith("/setbotname ")) {
      const name = text.slice("/setbotname".length).trim();
      if (!name) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /setbotname الاسم الجديد" }); return; }
      const r = await telegram(env, "setMyName", { name: name.slice(0, 64) });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: r.ok ? "✅ تم تغيير اسم البوت." : `❌ ${r.description ?? "فشل"}` });
      return;
    }
    if (text === "/setbotabout" || text.startsWith("/setbotabout ")) {
      const about = text.slice("/setbotabout".length).trim();
      if (!about) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /setbotabout النص القصير" }); return; }
      const r = await telegram(env, "setMyShortDescription", { short_description: about.slice(0, 120) });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: r.ok ? "✅ تم تغيير النص القصير (About)." : `❌ ${r.description ?? "فشل"}` });
      return;
    }
    if (text === "/setbotdescription" || text.startsWith("/setbotdescription ")) {
      const desc = text.slice("/setbotdescription".length).trim();
      if (!desc) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /setbotdescription الوصف الكامل" }); return; }
      const r = await telegram(env, "setMyDescription", { description: desc.slice(0, 255) });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: r.ok ? "✅ تم تغيير الوصف (Description)." : `❌ ${r.description ?? "فشل"}` });
      return;
    }
    if (text === "/hiddenbuttons" || text === "/hidebutton" || text.startsWith("/hidebutton ") || text === "/showbutton" || text.startsWith("/showbutton ")) {
      await handleHiddenUiCommand(env, message.chat.id, userId, text);
      return;
    }
    if (text === "/setcommands") { commandMenuReady.delete("admin"); await ensureCommandMenu(env, userId); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم تحديث قائمة الأوامر." }); return; }
    if (text === "/bulkedit" || text.startsWith("/bulkedit ")) {
      const args = text.slice("/bulkedit".length).trim();
      const match = /^([A-Ka-k])\s+(.+)$/u.exec(args);
      if (!match) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /bulkedit <عمود A-K> <قيمة> — يملأ الخلايا الفاضية في ذلك العمود (حتى 50 صف)." }); return; }
      const colIndex = match[1].toUpperCase().charCodeAt(0) - 65;
      const field = DICTIONARY_LOCAL_FIELDS[colIndex];
      const value = match[2];
      const targets = [];
      for (let i = 0; i < records.length && targets.length < 50; i += 1) {
        const rec = records[i];
        if (rec._deleted) continue;
        if (field && !String(rec[field] ?? "").trim()) targets.push({ index: i, row: i + 2, coptic: rec.coptic });
      }
      if (!targets.length) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ لا توجد خلايا فاضية في هذا العمود." }); return; }
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `⏳ سيُملأ ${targets.length} صفًا في العمود ${match[1].toUpperCase()} بقيمة «${escapeHtml(value.slice(0, 40))}»…` });
      inBackground(ctx, (async () => {
        const config = await driveConfig(env);
        if (!config) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ لم يتم ربط Sheets." }); return; }
        let ok = 0, fail = 0;
        for (const t of targets) {
          const values = DICTIONARY_LOCAL_FIELDS.map((f) => (f ? String(records[t.index]?.[f] ?? "") : ""));
          values[colIndex] = value;
          try {
            const r = await callAppsScript(config, { action: "dictionary_update", row: t.row, expected_coptic: t.coptic, values, by: { id: "813894692" } });
            if (r.ok) { if (field) records[t.index][field] = value; ok += 1; } else fail += 1;
          } catch { fail += 1; }
        }
        logAudit({ action: "bulkedit", userId: String(userId), column: field, value, updated: ok, failed: fail });
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ التعديل الجماعي: نجح ${ok}، فشل ${fail}.` });
      })());
      return;
    }
    if (text === "/gamify" || text.startsWith("/gamify ")) {
      const arg = text.slice("/gamify".length).trim().toLowerCase();
      if (arg === "on") { if (env.USERS) await storeCall(env, { op: "put", key: "gamify:on", value: true }); invalidateCache(gamifyCache); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم تفعيل النقاط ولوحة المتصدرين." }); }
      else if (arg === "off") { if (env.USERS) await storeCall(env, { op: "put", key: "gamify:on", value: false }); invalidateCache(gamifyCache); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إيقاف النقاط." }); }
      else await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `الوضع: ${(await gamifyOn(env)) ? "مفعّل" : "متوقف"}\n/gamify on | off` });
      return;
    }
    if (text === "/apikey" || text.startsWith("/apikey ")) {
      const parts = text.split(/\s+/u);
      const sub = parts[1] ?? "list";
      const keys = env.USERS ? ((await storeCall(env, { op: "get", key: "apikeys:list" })).value ?? []) : [];
      if (sub === "generate") {
        const key = `cdb_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
        keys.push(key);
        if (env.USERS) await storeCall(env, { op: "put", key: "apikeys:list", value: keys });
        invalidateCache(apiKeyCache);
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `🔑 المفتاح الجديد:\n<code>${escapeHtml(key)}</code>\nالاستخدام: /api/dictionary?key=...&q=كلمة`, parse_mode: "HTML" });
      } else if (sub === "revoke" && parts[2]) {
        const filtered = keys.filter((k) => k !== parts[2]);
        if (env.USERS) await storeCall(env, { op: "put", key: "apikeys:list", value: filtered });
        invalidateCache(apiKeyCache);
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إلغاء المفتاح." });
      } else {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `🔑 المفاتيح (${keys.length}):\n${keys.map((k) => `<code>${escapeHtml(k)}</code>`).join("\n") || "لا توجد. أنشئ بـ /apikey generate"}\n/apikey generate | revoke <key>`, parse_mode: "HTML" });
      }
      return;
    }
    if (text === "/ratelimit" || text.startsWith("/ratelimit ")) {
      const arg = Number(text.slice("/ratelimit".length).trim());
      if (!Number.isFinite(arg) || arg < 5) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✏️ الاستخدام: /ratelimit <عدد>\nالحد الحالي: ${await customRateLimit(env)} طلب / ${RATE_LIMIT_WINDOW_MS / 1000} ثوانٍ (الأدمن ×${RATE_LIMIT_ADMIN_MULTIPLIER}).` }); return; }
      if (env.USERS) await storeCall(env, { op: "put", key: "ratelimit:max", value: Math.round(arg) });
      invalidateCache(rateLimitCache);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم ضبط الحد على ${Math.round(arg)} طلب / ${RATE_LIMIT_WINDOW_MS / 1000} ثوانٍ.` });
      return;
    }
    if (text === "/reflinks") {
      if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ غير مفعّل." }); return; }
      const all = await storeCall(env, { op: "userpage", limit: 200 });
      const counts = new Map();
      for (const { record } of all.users ?? []) {
        if (record?.reflink) counts.set(record.reflink, (counts.get(record.reflink) ?? 0) + 1);
      }
      const lines = ["🔗 <b>روابط الدعوة</b>", "", ...[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `• ${escapeHtml(c)}: ${n} مستخدم`)];
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: lines.length > 3 ? lines.join("\n") : "لا توجد إحالات مسجلة. استخدم https://t.me/<البوت>?start=campaign", parse_mode: "HTML" });
      return;
    }
    if (text === "/uploadaudio" || text.startsWith("/uploadaudio ")) {
      const word = text.slice("/uploadaudio".length).trim();
      if (!word) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /uploadaudio <كلمة> ثم أرسل ملف الصوت/Voice." }); return; }
      await setAdminFlow(env, userId, { kind: "uploadaudio", word });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `🎙 أرسل الآن ملف الصوت (Voice أو audio) للكلمة «${escapeHtml(word.slice(0, 40))}».` });
      return;
    }
    if (text === "/exportanki") { await exportAnki(env, message.chat.id); return; }
    if (text === "/setmenubutton" || text.startsWith("/setmenubutton ")) {
      const arg = text.slice("/setmenubutton".length).trim();
      if (!arg) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /setmenubutton default  أو  /setmenubutton https://example.com" }); return; }
      const menuButton = arg === "default" ? { type: "default" } : { type: "web_app", text: "فتح", web_app: { url: arg } };
      const r = await telegram(env, "setChatMenuButton", { menu_button: menuButton });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: r.ok ? "✅ تم ضبط زر القائمة." : `❌ ${r.description ?? "فشل"}` });
      return;
    }
    if (text === "/spamlist") {
      const list = [...spamSuspects].slice(0, 30);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: list.length ? `⚠️ <b>مشتبه بهم بالسبام</b> (${list.length}):\n${list.map((id) => `• <code>${escapeHtml(id)}</code> — /ban ${id}`).join("\n")}` : "✅ لا يوجد مشتبه بهم.", parse_mode: "HTML" });
      return;
    }
    if (text === "/syncusers") {
      await inBackground(ctx, syncUsersBatch(env, message.chat.id));
      return;
    }
    if (text === "/syncreset") {
      if (env.USERS) await storeCall(env, { op: "put", key: USERS_SYNC_CURSOR, value: null });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم تصفير مؤشر المزامنة. المزامنة التالية ستبدأ من أول مستخدم." });
      return;
    }
    if (text === "/syncall") {
      const dc = await driveConfig(env);
      if (!dc) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ لم يتم ربط Apps Script بعد. تأكد من وجود سر APPS_SCRIPT_URL في GitHub وأعد النشر بـ setup_webhook=true." }); return; }
      const fast = text.includes("fast");
      if (env.USERS) await storeCall(env, { op: "sync_start", fromChat: message.chat.id, input: fast ? "fast" : "" });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: fast
        ? "⏳ بدأت المزامنة التلقائية السريعة (بدون جلب الأسماء). كل 50 مستخدم ثم انتظار 25 ثانية ثم المتابعة تلقائيًا."
        : "⏳ بدأت المزامنة التلقائية (فكرتك: مزامنة ثم انتظار ثم عودة). كل 50 مستخدم ثم 25 ثانية. أضف fast لتسريع: /syncall fast" });
      return;
    }
    if (text === "/synccancel") {
      if (env.USERS) await storeCall(env, { op: "sync_cancel" });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🛑 تم إيقاف المزامنة التلقائية." });
      return;
    }
    if (text === "/setwod" || text.startsWith("/setwod ")) {
      const word = text.slice("/setwod".length).trim();
      if (!word) {
        const config = await wordOfTheDayConfig(env);
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: config?.word ? `☀️ كلمة اليوم مضبوطة على «${escapeHtml(config.word)}» وتُرسل إلى ${config.chatId} يوميًا (آخر إرسال: ${config.lastSent ?? "لم يُرسل بعد"}).\nالاستخدام: /setwod <كلمة>` : "✏️ الاستخدام: /setwod <كلمة> — لتلقي كلمة اليوم تلقائيًا هنا كل يوم. نفّذها داخل المجموعة لإرسالها هناك.", parse_mode: "HTML" });
        return;
      }
      await setWordOfTheDay(env, { word: word.slice(0, 80), chatId: message.chat.id, lastSent: null });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم ضبط كلمة اليوم على «${escapeHtml(word.slice(0, 80))}» وستُرسل إلى هذه المحادثة تلقائيًا كل يوم.\nلإلغائها: /setwod off`, parse_mode: "HTML" });
      return;
    }
    if (text === "/autoreply" || text.startsWith("/autoreply ")) {
      const arg = text.slice("/autoreply".length).trim();
      if (!arg) {
        const list = await autoReplies(env);
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: list.length ? `🤖 الردود التلقائية الحالية (${list.length}):\n${list.map((r) => `• «${escapeHtml(r.trigger)}» → ${escapeHtml(r.reply.slice(0, 60))}`).join("\n")}\n\nلإضافة: /autoreply كلمة_التفويض = الرد\nللحذف: /autoreply حذف كلمة_التفويض` : "لا توجد ردود تلقائية.\nلإضافة: /autoreply كلمة_التفويض = الرد", parse_mode: "HTML" });
        return;
      }
      const removeMatch = /^حذف\s+(.+)$/u.exec(arg);
      if (removeMatch) {
        const trigger = normalize(removeMatch[1]);
        await setAutoReplies(env, (await autoReplies(env)).filter((r) => normalize(r.trigger) !== trigger));
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم حذف الرد التلقائي." });
        return;
      }
      const sep = arg.includes("=") ? "=" : arg.includes("|") ? "|" : null;
      const [trigger, ...rest] = sep ? arg.split(sep) : [];
      if (!sep || !trigger.trim() || !rest.join("=").trim()) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /autoreply كلمة_التفويض = الرد" }); return; }
      const list = (await autoReplies(env)).filter((r) => normalize(r.trigger) !== normalize(trigger));
      list.push({ trigger: trigger.trim().slice(0, 60), reply: rest.join("=").trim().slice(0, 400) });
      await setAutoReplies(env, list);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم حفظ الرد التلقائي لـ «${escapeHtml(trigger.trim())}».`, parse_mode: "HTML" });
      return;
    }
    if (text === "/searchlimit" || text.startsWith("/searchlimit ")) {
      const arg = text.slice("/searchlimit".length).trim();
      if (!/^\d+$/u.test(arg)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `الحد اليومي الحالي للبحث: <b>${await dailySearchLimit(env) || "بلا حد"}</b>\nالاستخدام: /searchlimit <عدد> (0 = بلا حد)`, parse_mode: "HTML" }); return; }
      await setDailySearchLimit(env, Number(arg));
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: Number(arg) ? `✅ تم ضبط الحد اليومي لعمليات البحث إلى ${Number(arg).toLocaleString("en-US")} بحث لكل مستخدم (الأدمن استثناء).` : "✅ تم إلغاء الحد اليومي." });
      return;
    }
    if (text === "/usagealert" || text.startsWith("/usagealert ")) {
      const arg = text.slice("/usagealert".length).trim();
      if (!/^\d+$/u.test(arg)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `تنبيه الاستخدام الحالي: <b>${Number((await alertsConfig(env))?.threshold ?? 0) || "معطّل"}</b>\nالاستخدام: /usagealert <عدد> (0 = إيقاف)`, parse_mode: "HTML" }); return; }
      await setAlertsConfig(env, { threshold: Number(arg) });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: Number(arg) ? `🚨 سيصلك تنبيه عندما تتجاوز طلبات اليوم ${Number(arg).toLocaleString("en-US")}.` : "✅ تم إيقاف تنبيهات الاستخدام." });
      return;
    }
    if (text === "/tplsave" || text.startsWith("/tplsave ")) {
      const name = text.slice("/tplsave".length).trim() || "افتراضي";
      await beginBroadcastFromTemplate(env, message.chat.id, userId, admin ?? {}, name, message);
      return;
    }
    if (text === "/tplsend" || text.startsWith("/tplsend ")) {
      const name = text.slice("/tplsend".length).trim() || "افتراضي";
      const templates = await broadcastTemplates(env);
      const tpl = templates[name];
      if (!tpl?.messageId) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `❌ لا يوجد قالب باسم «${escapeHtml(name)}». احفظ واحدًا بـ /tplsave ${name}.`, parse_mode: "HTML" }); return; }
      await telegram(env, "sendMessage", {
        chat_id: message.chat.id,
        text: `🧷 إرسال القالب «${escapeHtml(name)}» (المحفوظ) إلى المستخدمين؟`,
        parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: "🚀 إرسال الآن", callback_data: `tpl|go|${name}` }, { text: "❌ إلغاء", callback_data: "tpl|no" }]] },
      });
      return;
    }
    if (text === "/setwodtest") {
      const config = await wordOfTheDayConfig(env);
      if (!config?.word) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "☀️ كلمة اليوم غير مضبوطة. اضبطها أولًا بـ /setwod <كلمة>." }); return; }
      await sendWordOfTheDay(env, message.chat.id, { ...config, lastSent: null }, message.message_id);
      return;
    }
    if (text === "/optout" || text === "/optoutstats") { await beginOptOutStats(env, message.chat.id); return; }
    if (text === "/purge" || text.startsWith("/purge ")) {
      const days = Number(text.slice("/purge".length).trim()) || 30;
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `🗑 تأكيد: حذف كل المستخدمين المسجلين قبل أكثر من ${days} يومًا (غير المحظورين)؟`, reply_markup: { inline_keyboard: [[{ text: `✅ نعم، احذف الخاملين (${days} يوم)`, callback_data: `ad|purgeconfirm|${days}` }, { text: "❌ إلغاء", callback_data: "ad|purgecancel" }]] } });
      return;
    }
    if (text === "/resetuser" || text.startsWith("/resetuser ")) {
      const id = text.slice("/resetuser".length).trim();
      if (!/^\d+$/u.test(id)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /resetuser <user_id> — يحذف بيانات المستخدم ليعيد التسجيل من الصفر." }); return; }
      const result = await storeCall(env, { op: "resetuser", userId: id });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: result?.ok ? `✅ تم تصفير بيانات المستخدم <code>${escapeHtml(id)}</code>${result.hadName ? " (كان مسجلاً باسم)" : ""}؛ سيعيد التسجيل في أول رسالة.` : "❌ المستخدم غير موجود في التخزين.", parse_mode: "HTML" });
      return;
    }
    if (text === "/pinhere" || text.startsWith("/pin ")) {
      const target = text === "/pinhere" ? message.reply_to_message : null;
      const idToPin = target?.message_id ?? Number(text.slice("/pin ".length).trim());
      if (!idToPin) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /pin <message_id>، أو رد على رسالة بـ /pinhere. أضف البوت مشرفًا في المجموعة بصلاحية التثبيت." }); return; }
      const result = await telegram(env, "pinChatMessage", { chat_id: message.chat.id, message_id: idToPin, disable_notification: false });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: result?.ok ? "📌 تم تثبيت الرسالة." : `❌ تعذّر التثبيت: ${result?.description ?? "خطأ غير معروف"}` });
      return;
    }
    if (text === "/unpin") {
      const result = await telegram(env, "unpinAllChatMessages", { chat_id: message.chat.id });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: result?.ok ? "📌 تم فك كل الرسائل المثبتة." : `❌ تعذّر: ${result?.description ?? "خطأ"}` });
      return;
    }
    if (text === "/health" || text === "/healthcheck") { await sendHealthCheck(env, message.chat.id); return; }
    if (text === "/uptime") { await sendUptime(env, message.chat.id); return; }
    if (text === "/note" || text.startsWith("/note ")) {
      const note = text.slice("/note".length).trim();
      if (!note) {
        const all = await adminNotes(env);
        const mine = all[String(userId)];
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: mine ? `📝 ملاحظتك المحفوظة:\n${escapeHtml(mine.note)}\n(${mine.at})\nللحذف: /note حذف` : "لا توجد ملاحظة محفوظة.\n✏️ الاستخدام: /note نص الملاحظة", parse_mode: "HTML" });
        return;
      }
      if (/^حذف$/u.test(note)) { await setAdminNote(env, userId, null); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم حذف ملاحظتك." }); return; }
      await setAdminNote(env, userId, note);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم حفظ ملاحظتك. اعرضها بـ /note" });
      return;
    }
    if (text === "/rules" || text.startsWith("/rules ")) {
      const body = text.slice("/rules".length).trim();
      if (!body) {
        const current = await rulesText(env);
        if (!current) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "📜 لا توجد قواعد مضبوطة بعد.\nكأدمن: /rules نص القواعد — وحينها يستطيع أي عضو عرضها بـ /rules" }); return; }
      }
      if (!isAdmin(env, userId)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `📜 <b>قواعد البوت والمجموعات</b>\n\n${escapeHtml((await rulesText(env)) || "لم تُضبط القواعد بعد.")}`, parse_mode: "HTML" }); return; }
      if (/^حذف$/u.test(body)) { await setRulesText(env, ""); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ حُذفت نص القواعد." }); return; }
      await setRulesText(env, body);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ حُفظت القواعد. أي عضو يراها بـ /rules:\n${escapeHtml(body)}`, parse_mode: "HTML" });
      return;
    }
    if (text === "/warn" || text.startsWith("/warn ")) {
      const parts = text.split(/\s+/u);
      const target = parts[1] ?? "";
      const reason = text.slice("/warn".length + target.length + 1).trim();
      if (!/^\d+$/u.test(target)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /warn <user_id> [سبب] — عند التحذير الثالث يُحظر المستخدم تلقائيًا." }); return; }
      const count = await addWarn(env, target, reason);
      await logAdminAction(env, userId, "warn", `${target} #${count}`);
      if (count >= WARN_AUTOban) {
        await tempBanUser(env, target, 24, "ثلاثة تحذيرات");
        await resetWarns(env, target);
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `🚫 وصل المستخدم <code>${escapeHtml(target)}</code> إلى ${WARN_AUTOban} تحذيرات، فحُظر تلقائيًا 24 ساعة وتصفيرت تحذيراته.`, parse_mode: "HTML" });
        return;
      }
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `⚠️ تحذير ${count}/${WARN_AUTOban} للمستخدم <code>${escapeHtml(target)}</code>${reason ? ` — ${escapeHtml(reason.slice(0, 100))}` : ""}.`, parse_mode: "HTML" });
      return;
    }
    if (text === "/warns" || text.startsWith("/warns ")) {
      const target = text.slice("/warns".length).trim();
      if (!/^\d+$/u.test(target)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /warns <user_id> — عرض تحذيرات مستخدم. التصفير: /resetwarns <id>" }); return; }
      const warns = await userWarns(env, target);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: warns.length ? `⚠️ تحذيرات المستخدم <code>${escapeHtml(target)}</code> (${warns.length}):\n${warns.map((w, i) => `${i + 1}. ${escapeHtml(w.reason || "بدون سبب")} — ${w.at.slice(0, 10)}`).join("\n")}` : `✅ المستخدم <code>${escapeHtml(target)}</code> بلا تحذيرات.`, parse_mode: "HTML" });
      return;
    }
    if (text === "/resetwarns" || text.startsWith("/resetwarns ")) {
      const target = text.slice("/resetwarns".length).trim();
      if (!/^\d+$/u.test(target)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /resetwarns <user_id>" }); return; }
      await resetWarns(env, target);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم تصفير تحذيرات المستخدم <code>${escapeHtml(target)}</code>.`, parse_mode: "HTML" });
      return;
    }
    if (text === "/tempban" || text.startsWith("/tempban ")) {
      const parts = text.split(/\s+/u);
      const target = parts[1] ?? "";
      const hours = Number(parts[2] ?? NaN);
      if (!/^\d+$/u.test(target) || !Number.isFinite(hours) || hours <= 0) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /tempban <user_id> <ساعات> [سبب] — يُرفع الحظر تلقائيًا بعد انتهاء المدة." }); return; }
      const reason = parts.slice(3).join(" ");
      await tempBanUser(env, target, hours, reason);
      await logAdminAction(env, userId, "tempban", `${target} ${hours}h`);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `⏳ حُظر المستخدم <code>${escapeHtml(target)}</code> مؤقتًا لمدة ${hours} ساعة (ينتهي تلقائيًا).`, parse_mode: "HTML" });
      return;
    }
    if (text === "/wordinfo" || text.startsWith("/wordinfo ")) {
      const word = text.slice("/wordinfo".length).trim();
      if (!word) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /wordinfo <كلمة> — كل الحقول الخام للكلمة ورقم صفها وحالة الصوت." }); return; }
      await sendWordInfo(env, message.chat.id, word);
      return;
    }
    if (text === "/searchcount" || text.startsWith("/searchcount ")) {
      const word = text.slice("/searchcount".length).trim();
      if (!word) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /searchcount <كلمة> — كم مرة بحثها المستخدمون." }); return; }
      const count = await wordSearchCount(env, word);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `🔎 كلمة «${escapeHtml(word.slice(0, 60))}» بحثت <b>${Number(count).toLocaleString("en-US")}</b> مرة.`, parse_mode: "HTML" });
      return;
    }
    // ---- Batch 5 admin commands: aliases, MOTD, manual points ----
    if (text === "/alias" || text.startsWith("/alias ")) {
      const arg = text.slice("/alias".length).trim();
      if (!arg) {
        const all = await aliasList(env);
        const rows = Object.entries(all).slice(0, 30).map(([trigger, target]) => `• «${escapeHtml(trigger)}» → بحث: ${escapeHtml(target)}`);
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: rows.length ? `🔀 <b>اختصارات البحث</b> (${Object.keys(all).length}):\n${rows.join("\n")}\n\nإضافة: /alias اختصار = كلمة القاموس\nحذف: /alias حذف اختصار` : "🔀 لا توجد اختصارات بحث.\nإضافة: /alias اختصار = كلمة القاموس\nحين يكتب المستخدم الاختصار يبحث له البوت عن الكلمة المقصودة فورًا.", parse_mode: "HTML" });
        return;
      }
      const removeMatch = /^حذف\s+(.+)$/u.exec(arg);
      if (removeMatch) { await setAlias(env, removeMatch[1].trim(), null); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ حُذف الاختصار." }); return; }
      const sep = arg.includes("=") ? "=" : arg.includes("|") ? "|" : null;
      const [trigger, ...rest] = sep ? arg.split(sep) : [];
      const target = rest.join("=").trim();
      if (!sep || !trigger.trim() || !target) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /alias اختصار = كلمة القاموس" }); return; }
      await setAlias(env, trigger.trim(), target);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ حين يكتب أي مستخدم «${escapeHtml(trigger.trim())}» سينفّذ البحث عن «${escapeHtml(target)}» فورًا.`, parse_mode: "HTML" });
      return;
    }
    if (text === "/motd" || text.startsWith("/motd ")) {
      const body = text.slice("/motd".length).trim();
      if (!body) { const current = await motdText(env); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: current ? `📢 رسالة اليوم الحالية:\n${escapeHtml(current)}\n\nتغيير: /motd النص\nحذف: /motd حذف` : "📢 لا توجد رسالة يوم مضبوطة.\n✏️ الاستخدام: /motd النص — تُرسل مرة واحدة يوميًا لكل مستخدم عند /start.", parse_mode: "HTML" }); return; }
      if (/^حذف$/u.test(body)) { await setMotd(env, ""); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ حُذفت رسالة اليوم." }); return; }
      await setMotd(env, body);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ حُفظت رسالة اليوم وستصل لكل مستخدم مرة واحدة عند /start:\n${escapeHtml(body)}`, parse_mode: "HTML" });
      return;
    }
    if (text === "/points" || text.startsWith("/points ")) {
      const parts = text.split(/\s+/u);
      const target = parts[1] ?? "";
      const amount = Number(parts[2] ?? NaN);
      if (!/^\d+$/u.test(target) || !Number.isFinite(amount) || amount === 0) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /points <user_id> <عدد> — عدد موجب لمنح نقاط وسالب لخصمها." }); return; }
      const newScore = await awardPoints(env, target, amount);
      if (newScore == null) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ التخزين غير مفعّل." }); return; }
      await logAdminAction(env, userId, "points", `${target} ${amount > 0 ? "+" : ""}${amount}`);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `🏆 رصيد المستخدم <code>${escapeHtml(target)}</code> أصبح <b>${Number(newScore).toLocaleString("en-US")}</b> نقطة.`, parse_mode: "HTML" });
      return;
    }
    if (text === "/reply" || text.startsWith("/reply ")) { await handleAdminReply(env, message, text); return; }
    if (text === "/setdrive" || text.startsWith("/setdrive ")) {
      await setDriveConfig(env, message, text.slice("/setdrive".length).trim());
      return;
    }
    if (text === "/record" || text === "/record_voice") {
      await beginVoiceRecording(env, message.chat.id, userId, admin ?? {});
      return;
    }
    if (text === "/record_choose" || text === "/record_select") {
      await beginVoiceChoice(env, message.chat.id, userId, admin ?? {});
      return;
    }
    if (text === "/setarchive" || text.startsWith("/setarchive ")) {
      await setArchiveChat(env, message, text.slice("/setarchive".length));
      return;
    }
    if (text === "/voice_delete_all") {
      await askDeleteManyVoices(env, message.chat.id, userId, admin ?? {}, "", true);
      return;
    }
    if (text === "/voice_delete_many" || text.startsWith("/voice_delete_many ")) {
      await askDeleteManyVoices(env, message.chat.id, userId, admin ?? {}, text.slice("/voice_delete_many".length));
      return;
    }
    if (text === "/voice_delete" || text.startsWith("/voice_delete ")) {
      await askDeleteVoice(env, message.chat.id, text.slice("/voice_delete".length));
      return;
    }
    if (text === "/record_stop") {
      await stopVoiceRecording(env, message.chat.id, userId, admin ?? {});
      return;
    }
    if (await handleAdminFlow(env, message, userId, admin, text)) return;
    // menu builder (admin only): guided flows + panel commands.
    if (text === "/cancel" && String(admin?.adminFlow?.kind ?? "").startsWith("mb_")) {
      await clearAdminFlow(env, userId);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إلغاء العملية الحالية." });
      return;
    }
    if ((message.photo || message.video || message.audio || message.document) && (await studio.handleMedia(env, message.chat.id, userId, message))) {
      return;
    }
    if (text === "/menuadmin") { await studio.handleCommand(env, message.chat.id, userId); return; }
    // Bulk "learn" lessons import (admin only, resumable in batches).
    if (text === "/importlearn" || text.startsWith("/importlearn ")) { await handleImportLearn(env, message.chat.id, userId, text, ctx); return; }
    // The menu editor has a single entry point now: /menuadmin opens the
    // bottom-button studio. The old /addmenu, /addbutton, /delbutton, /movebtn,
    // /addvideo, /videolist and /delvideo commands no longer send inline panels.
    if (/^\/(addmenu|addbutton|delmenu|delbutton|movebtn|addvideo|videolist|delvideo)\b/u.test(text)) {
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🧩 محرر القوائم يعمل الآن بأزرار أسفل الشاشة.\nاستخدم /menuadmin ثم اختر من الأزرار (لا توجد أزرار inline بعد الآن).", reply_markup: { remove_keyboard: true } });
      await studio.handleCommand(env, message.chat.id, userId);
      return;
    }
    if (admin?.adminFlow?.kind === "uploadaudio" && (message.voice || message.audio)) {
      await uploadAdminAudio(env, message, userId, admin);
      return;
    }
    if (admin?.voiceRec && (message.voice || message.audio)) {
      await captureVoiceRecording(env, message, userId, admin, ctx);
      return;
    }
    if (admin?.voicePick && text && !text.startsWith("/")) {
      const view = await renderVoiceWordSuggestions(text, env);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: view.text, ...(view.reply_markup ? { reply_markup: view.reply_markup } : {}) });
      return;
    }
    if (admin?.bc === "schedule-await" && !text.startsWith("/")) {
      await captureScheduleMessage(env, message, userId, admin);
      return;
    }
    if (admin?.bc?.mode === "schedule") {
      if (!text || text.startsWith("/")) {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🕐 اكتب الميعاد نصًا: «بعد ساعتين» أو «بكرة 08:00» أو «26/11 08:00». (/cancel للإلغاء)" });
        return;
      }
      await handleScheduleTime(env, message, userId, admin, text);
      return;
    }
    if (admin?.bc === "await" && !text.startsWith("/")) {
      // tpl_name flow: capture the message as a broadcast template content, then confirm.
      if (admin?.adminFlow?.kind === "tpl_name") {
        const name = String(admin.adminFlow.name ?? "افتراضي");
        await storeCall(env, { op: "template_save", key: name, fromChat: message.chat.id, messageId: message.message_id });
        await clearAdminFlow(env, userId);
        await saveUser(env, userId, { ...(admin ?? {}), bc: undefined });
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `🧷 تم حفظ القالب «${escapeHtml(name)}». أرسله للمستخدمين في أي وقت بـ /tplsend ${name}.`, parse_mode: "HTML" });
        return;
      }
      await captureBroadcast(env, message, userId, admin);
      return;
    }
    // ---- Batch 4 admin commands ----
    if (text === "/feature" || text.startsWith("/feature ")) {
      const arg = text.slice("/feature".length).trim();
      if (!arg) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: await featureFlagsText(env), parse_mode: "HTML" }); return; }
      const parts = arg.split(/\s+/u); const flag = parts[0]; const on = parts[1] ?? "on";
      if (!Object.prototype.hasOwnProperty.call(FEATURE_DEFAULTS, flag)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `❌ ميزة غير معروفة. المتاحة: ${Object.keys(FEATURE_DEFAULTS).join(", ")}` }); return; }
      await setFeatureFlag(env, flag, on !== "off"); await logAdminAction(env, userId, "feature", `${flag}=${on}`);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ ميزة «${flag}» ${on !== "off" ? "مفعّلة" : "موقوفة"}.` }); return;
    }
    if (text === "/blacklist" || text.startsWith("/blacklist ")) {
      const arg = text.slice("/blacklist".length).trim();
      if (!arg) { const list = await blacklistedWords(env); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: list.length ? `🚫 <b>الكلمات المحظورة</b> (${list.length}):\n${list.map((w) => `• ${escapeHtml(w)}`).join("\n")}` : "✅ لا توجد كلمات محظورة.\n/blacklist add <كلمة>", parse_mode: "HTML" }); return; }
      const parts = arg.split(/\s+/u); const sub = parts[0]; const word = parts.slice(1).join(" ");
      if (sub === "add" && word) { await addBlacklist(env, word); await logAdminAction(env, userId, "blacklist_add", word); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ أُضيفت «${escapeHtml(word.slice(0, 40))}» إلى القائمة السوداء.` }); }
      else if (sub === "remove" && word) { await removeBlacklist(env, word); await logAdminAction(env, userId, "blacklist_remove", word); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ أُزيلت «${escapeHtml(word.slice(0, 40))}».` }); }
      else await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ /blacklist add <كلمة> | remove <كلمة> | list" });
      return;
    }
    if (text === "/whitelist" || text.startsWith("/whitelist ")) {
      const arg = text.slice("/whitelist".length).trim();
      if (!arg) { const mode = await whitelistModeOn(env); const list = await whitelistUsers(env); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `الوضع: ${mode ? "🟢 مفعّل (فعلًا القائمة البيضاء فقط)" : "🔴 متوقف"}\nالمستخدمون (${list.length}): ${list.map((id) => `<code>${escapeHtml(id)}</code>`).join(", ") || "لا يوجد"}\n/whitelist on|off | add <id> | remove <id>`, parse_mode: "HTML" }); return; }
      const parts = arg.split(/\s+/u); const sub = parts[0];
      if (sub === "on") { await setWhitelistMode(env, true); await logAdminAction(env, userId, "whitelist_on"); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم تفعيل وضع القائمة البيضاء. فقط المستخدمون المدرجون والأدمن يمكنهم استخدام البوت." }); }
      else if (sub === "off") { await setWhitelistMode(env, false); await logAdminAction(env, userId, "whitelist_off"); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إيقاف وضع القائمة البيضاء." }); }
      else if (sub === "add" && /^\d+$/u.test(parts[1] ?? "")) { await addWhitelistUser(env, parts[1]); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ أُضيف <code>${escapeHtml(parts[1])}</code>.` }); }
      else if (sub === "remove" && /^\d+$/u.test(parts[1] ?? "")) { await removeWhitelistUser(env, parts[1]); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ أُزيل <code>${escapeHtml(parts[1])}</code>.` }); }
      else await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ /whitelist on|off | add <id> | remove <id>" });
      return;
    }
    if (text === "/clearcache") { invalidateAllCaches(); await logAdminAction(env, userId, "clearcache"); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم مسح كل الكاش (مستخدمون، أوامر، ميزات، قوالب، إلخ)." }); return; }
    if (text === "/msg" || text.startsWith("/msg ")) {
      const arg = text.slice("/msg".length).trim();
      const match = /^(\d+)\s+([\s\S]+)$/u.exec(arg);
      if (!match) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /msg <user_id> <نص الرسالة>" }); return; }
      const r = await telegram(env, "sendMessage", { chat_id: match[1], text: match[2].slice(0, 3500) });
      await logAdminAction(env, userId, "msg", match[1]);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: r?.ok ? "✅ تم إرسال الرسالة." : `❌ فشل: ${r?.description ?? "unknown"}` }); return;
    }
    if (text === "/topusers") { await sendTopUsersReport(env, message.chat.id); return; }
    if (text === "/hourly") { await sendHourlyReport(env, message.chat.id); return; }
    if (text === "/integrity") { await sendIntegrityReport(env, message.chat.id); return; }
    if (text === "/nopronounce" || text.startsWith("/nopronounce")) { await sendMissingPronounceReport(env, message.chat.id, Number(text.split(/\s+/u)[1]) || 30); return; }
    if (text === "/noaudio" || text.startsWith("/noaudio")) { await sendMissingAudioReport(env, message.chat.id, Number(text.split(/\s+/u)[1]) || 30); return; }
    if (text === "/findempty" || text.startsWith("/findempty ")) { await sendFindEmptyReport(env, message.chat.id, text.slice("/findempty".length).trim()); return; }
    if (text === "/livesearch") { await sendLiveSearchesReport(env, message.chat.id); return; }
    if (text === "/livemon") { await toggleLiveMonitor(env, message.chat.id); return; }
    if (text === "/conversations" || text === "/liveusers") { await sendConversationsReport(env, message.chat.id); return; }
    if (text === "/khmi") { await handleKhmiStatus(env, message.chat.id); return; }
    // /oralquiz — admin only, hidden: start the oral quiz — the last
    // opened lesson with quiz data, else the bundled trial lesson.
    // A student typing it gets no reply at all (general section below).
    if (text === "/oralquiz") {
      await startOralQuiz(env, message.chat.id, userId);
      return;
    }
    // /addquiz — admin only, hidden: build an oral quiz yourself, from
    // the bot — pick a lesson, send a word, send ONE voice (the 3
    // pronunciations spoken in one file), tap which number is correct.
    // Voices are stored in the UserStore DO (no R2 write from the
    // Worker), so it costs 0 Worker requests.
    // A student typing it gets no reply at all (general section below).
    if (text === "/addquiz") {
      const buildUser = await getUser(env, userId);
      await saveUser(env, userId, { ...(buildUser ?? {}), certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeScreenshotAwaiting: undefined, copticNameAwaiting: undefined, translateAwaiting: undefined, voiceRec: undefined, voicePick: undefined, adminFlow: undefined, oralQuiz: undefined, oralQuizBuild: newBuildState(), oralQuizEdit: undefined });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🎙 اختار الدرس اللي عايز تضيف له اختبار شفوي:", reply_markup: buildLessonPickerKeyboard() });
      return;
    }
    // /editquiz — admin only, hidden: replace a word's single voice,
    // change which number is correct, or delete the whole word.
    // A student typing it gets no reply at all (general section below).
    if (text === "/editquiz") {
      const editUser = await getUser(env, userId);
      const store = (payload) => storeCall(env, payload);
      const options = [];
      for (const option of oralQuizLessonOptions()) {
        if (await quizHasData(store, option.id)) options.push(option);
      }
      await saveUser(env, userId, { ...(editUser ?? {}), certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeScreenshotAwaiting: undefined, copticNameAwaiting: undefined, translateAwaiting: undefined, voiceRec: undefined, voicePick: undefined, adminFlow: undefined, oralQuiz: undefined, oralQuizBuild: undefined, oralQuizEdit: newEditState() });
      if (!options.length) {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "لسه مفيش اختبار شفوي لأي درس — ضيف واحد بـ /addquiz." });
        return;
      }
      const rows = [];
      for (let i = 0; i < options.length; i += 2) rows.push(options.slice(i, i + 2).map((o) => ({ text: o.label })));
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ اختار الدرس اللي عايز تعدّل اختباره الشفوي:", reply_markup: { keyboard: rows, resize_keyboard: true } });
      return;
    }
    // /quizresults — admin only, hidden: every saved oral-quiz grade
    // (student, lesson, score/total). A student typing it gets no reply
    // at all (general section below).
    if (text === "/quizresults") {
      const entries = await listQuizResults((payload) => storeCall(env, payload));
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: formatQuizResults(entries, (id) => oralLessonTitle(id)) });
      return;
    }
    // /resetcode — hidden admin-only: clear the caller's own stored
    // get-code record so the next /getcode runs the full flow again
    // (re-test). Not in /start, /help or the side menu; a student
    // typing /resetcode gets no reply at all (general section below).
    if (text === "/resetcode") { await resetGetCodeRecord(env, message.chat.id, userId); return; }
    // /translate — sentence translator (admin-only, Telegram-only experiment):
    // multi-word input → sentence translation; a single word falls through to
    // the public /translate word view; bare /translate asks for a sentence.
    // The session stays open until /cancel, /menu or /start (like the cert
    // flow): after one translation the next message is translated too.
    if (text === "/translate" || text.startsWith("/translate ")) {
      const arg = text.slice("/translate".length).trim();
      if (arg && arg.includes(" ")) {
        const u = known ?? await getUser(env, userId);
        await saveUser(env, userId, { ...(u ?? {}), translateAwaiting: true });
        patchRegisteredCache(userId, { translateAwaiting: true });
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: formatTranslation(arg) });
        return;
      }
      if (!arg) {
        const u = known ?? await getUser(env, userId);
        await saveUser(env, userId, { ...(u ?? {}), translateAwaiting: true });
        patchRegisteredCache(userId, { translateAwaiting: true });
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✍️ اكتب الجملة بالعربي أو بالإنجليزي أو بالفرنسي أو بالألماني — أو بالقبطي للترجمة العكسية. للتبديل بين لغات الترجمة العكسية اكتب en أو fr أو de أو ar." });
        return;
      }
    }
    if (text === "/userchat" || text.startsWith("/userchat ")) { await sendUserChatReport(env, message.chat.id, text.slice("/userchat".length).trim()); return; }
    if (text === "/exportsearch") { await exportSearchHistoryCsv(env, message.chat.id); return; }
    if (text === "/resetstats") { await resetAnalyticsData(env, message.chat.id); await logAdminAction(env, userId, "resetstats"); return; }
    if (text === "/adminaudit") { await sendAdminAuditReport(env, message.chat.id); return; }
    if (text === "/setbanmsg" || text.startsWith("/setbanmsg ")) {
      const arg = text.slice("/setbanmsg".length).trim();
      if (!arg) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `الرسالة الحالية: ${escapeHtml(await customBanMessage(env)) || "(الافتراضية)"}\n✏️ /setbanmsg <نص الرسالة> | /setbanmsg reset` }); return; }
      if (arg === "reset") { await setBanMessage(env, ""); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تمت إعادة رسالة الحظر إلى الافتراضية." }); }
      else { await setBanMessage(env, arg); await logAdminAction(env, userId, "setbanmsg"); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم حفظ رسالة الحظر الجديدة." }); }
      return;
    }
    if (text === "/setmaintmsg" || text.startsWith("/setmaintmsg ")) {
      const arg = text.slice("/setmaintmsg".length).trim();
      if (!arg) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `الرسالة الحالية: ${escapeHtml(await customMaintenanceMessage(env)) || "(الافتراضية)"}\n✏️ /setmaintmsg <نص> | /setmaintmsg reset` }); return; }
      if (arg === "reset") { await setMaintenanceMessage(env, ""); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تمت إعادة رسالة الصيانة إلى الافتراضية." }); }
      else { await setMaintenanceMessage(env, arg); await logAdminAction(env, userId, "setmaintmsg"); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم حفظ رسالة الصيانة الجديدة." }); }
      return;
    }
    if (text === "/slowmode" || text.startsWith("/slowmode ")) {
      const arg = text.slice("/slowmode".length).trim().toLowerCase();
      const cfg = await slowModeConfig(env);
      if (!arg) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `الوضع: ${cfg.on ? `🟢 مفعّل (${cfg.seconds} ثانية بين كل بحث)` : "🔴 متوقف"}\n/slowmode on | off | <ثواني>` }); return; }
      if (arg === "on") { await setSlowModeConfig(env, { on: true, seconds: cfg.seconds }); await logAdminAction(env, userId, "slowmode_on"); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم تفعيل الوضع البطيء: ${cfg.seconds} ثانية بين كل بحث (للغير أدمن).` }); }
      else if (arg === "off") { await setSlowModeConfig(env, { on: false, seconds: cfg.seconds }); await logAdminAction(env, userId, "slowmode_off"); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إيقاف الوضع البطيء." }); }
      else if (/^\d+$/u.test(arg)) { const s = Math.max(1, Math.min(60, Number(arg))); await setSlowModeConfig(env, { on: cfg.on, seconds: s }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم ضبط مدة الوضع البطيء على ${s} ثانية.` }); }
      else await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ /slowmode on | off | <ثواني 1-60>" });
      return;
    }
    if (text === "/testbroadcast") {
      const admins = adminIds(env);
      for (const id of admins) await telegram(env, "sendMessage", { chat_id: id, text: "🧪 <b>رسالة تجريبية من الإرسال الجماعي</b>\nإذا رأيت هذه الرسالة، فإن الإرسال الجماعي يعمل بشكل صحيح.", parse_mode: "HTML" }).catch(() => null);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم إرسال رسالة تجريبية إلى ${admins.length} أدمن.` }); return;
    }
    if (text === "/bcpause") { await setBroadcastControl(env, { paused: true }); await logAdminAction(env, userId, "bcpause"); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⏸️ تم إيقاف الإرسال الجماعي مؤقتًا (سيتوقف عند المستلم التالي)." }); return; }
    if (text === "/bcresume") { await setBroadcastControl(env, { paused: false }); await logAdminAction(env, userId, "bcresume"); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "▶️ تم استئناف الإرسال الجماعي." }); return; }
    if (text === "/bccancel") {
      if (env.USERS) await storeCall(env, { op: "put", key: BROADCAST_CTRL_KEY, value: { paused: true, cancel: true } });
      await logAdminAction(env, userId, "bccancel");
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🛑 تم طلب إلغاء الإرسال الجماعي. سيتوقف قريبًا." }); return;
    }
    if (text === "/importusers" || text.startsWith("/importusers")) {
      if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ تخزين المستخدمين غير مفعّل." }); return; }
      const arg = text.slice("/importusers".length).trim();
      if (arg) { await importUserIds(env, message.chat.id, arg); return; }
      await setAdminFlow(env, userId, { kind: "importusers" });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "📥 أرسل الآن قائمة معرّفات المستخدمين (رقم في كل سطر أو مفصولة بفواصل/مسافات).\nستُسجّل دفعة واحدة في قاعدة بيانات البوت للإرسال الجماعي." });
      return;
    }
    if (text === "/importsheet" || text.startsWith("/importsheet ")) {
      if (!env.USERS) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "❌ تخزين المستخدمين غير مفعّل." }); return; }
      const arg = text.slice("/importsheet".length).trim();
      if (!arg) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /importsheet <رابط_الورقة> [اسم_التبويب]\nمثال: /importsheet https://docs.google.com/spreadsheets/d/XXXX/edit bot\nيستورد المعرّفات من العمود الأول." }); return; }
      await importFromSheet(env, message.chat.id, arg);
      return;
    }
    if (text === "/recoverusers" || text === "/recover") { await recoverMissingUsers(env, message.chat.id, ctx); return; }
    if (text === "/bulkadd") { await setAdminFlow(env, userId, { kind: "bulk_add" }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "📥 أرسل الآن الكلمات، كل كلمة في سطر، مفصولة بـ | بهذا الترتيب:\nقبطي | النطق | المعنى | English | Français | Deutsch | اليوناني | الأصل | النوع\n\nمثال:\nⲁⲛⲁⲩ | [anaʊ] | ماء | water | eau | Wasser | — | قبطي | اسم\n\nالحقلان المطلوبان: القبطي والمعنى. اكتب — لحقل تريد تركه فاضيًا." }); return; }
    if (text === "/bcspeed" || text.startsWith("/bcspeed ")) {
      const secs = Number(text.split(/\s+/u)[1]);
      if (!Number.isFinite(secs) || secs < 1 || secs > 60) { const cur = env.USERS ? (((await storeCall(env, { op: "get", key: "bc:perUserDelay" })).value ?? 5000) / 1000) : 5; await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `⏱ التأخير الحالي بين كل مستخدم في الإرسال الجماعي: ${cur} ثانية.\n✏️ الاستخدام: /bcspeed <عدد_الثواني> (من 1 إلى 60).` }); return; }
      await storeCall(env, { op: "put", key: "bc:perUserDelay", value: Math.round(secs * 1000) });
      await logAdminAction(env, userId, "bcspeed", `${secs}s`);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تم ضبط التأخير بين كل مستخدم في الإرسال الجماعي على ${secs} ثانية. سينفذ في الإرسال القادم.` });
      return;
    }
    if (text === "/userfind" || text.startsWith("/userfind ")) { const q = text.slice("/userfind".length).trim(); if (!q) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✏️ الاستخدام: /userfind <اسم أو معرف المستخدم> — ستظهر أزرار رد سريع بدون كتابة المعرف." }); return; } await findUsers(env, message.chat.id, q); return; }
    if (text === "/blockedusers") { await listBlockedUsers(env, message.chat.id); return; }
    if (text === "/configexport") { await exportConfigBackup(env, message.chat.id); return; }
  }
  if (text === "/start" || text.startsWith("/start ")) {
    if (!env.USERS) {
      // No user store bound: registration is unavailable, so fall back to the plain help text.
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "اكتب الكلمة مباشرة للبحث." });
      return;
    }
    const user = known ?? await getUser(env, userId);
    if (user?.certAwaiting || user?.faqCertLevel || user?.faqLearnLevel || user?.getcodeStep || user?.getcodeScreenshotAwaiting || user?.copticNameAwaiting || user?.translateAwaiting || user?.oralQuiz || user?.oralQuizBuild || user?.oralQuizEdit) await saveUser(env, userId, { ...user, certAwaiting: undefined, faqCertLevel: undefined, faqLearnLevel: undefined, getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined, copticNameAwaiting: undefined, translateAwaiting: undefined, oralQuiz: undefined, oralQuizBuild: undefined, oralQuizEdit: undefined });
    // Referral link tracking: /start <campaign> remembers the source for new users.
    const startParam = text.startsWith("/start ") ? text.slice(7).trim() : "";
    // v2: deep link /start word_<id> opens that word directly (old shared
    // links still work — only the share button/display was removed 2026-12-09).
    // word_<id>_<lang> opens it as if searched in that language: the first
    // translation in that language is the synthetic search key, so the card
    // (labels, word) renders in that language; no translation
    // means the Arabic card, as before.
    const wordLink = /^word_(\d+)(?:_(en|fr|de))?$/u.exec(startParam);
    if (wordLink) {
      const index = recordIndexById().get(Number(wordLink[1])) ?? -1;
      if (index >= 0) {
        const key = wordLink[2] ? translationInLanguage(records[index], wordLink[2]) : "";
        await sendRecord(env, message.chat.id, index, -1, key, message.message_id);
        return;
      }
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ هذه الكلمة غير موجودة في القاموس." });
      return;
    }
    const menuLink = /^menu_(.+)$/u.exec(startParam);
    if (menuLink) {
      await openReplyMenu(env, message.chat.id, userId, menuLink[1]);
      return;
    }
    if (startParam && !user?.registeredAt) {
      inBackground(ctx, trackReflink(env, startParam));
      if (env.USERS) await saveUser(env, userId, { ...user, reflink: startParam });
    }
    if (user?.name) {
      await sendWelcome(env, message.chat.id, user.name);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: await buildCommandsHelpText(env, userId), parse_mode: "HTML", disable_web_page_preview: true });
      return;
    }
    await saveUser(env, userId, { ...user, awaitingName: true });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: FIRST_TIME_TEXT });
    return;
  }
  if (text === "/learn" || text.startsWith("/learn ")) {
    await telegram(env, "sendMessage", {
      chat_id: message.chat.id,
      text: "هذا هو بوت تعلم اللغة القبطية من الصفر: https://t.me/Coptic2_bot",
    });
    return;
  }
  if (text === "/random" || text.startsWith("/random ")) {
    const index = Math.floor(Math.random() * records.length);
    await sendRecord(env, message.chat.id, index, -1, "", message.message_id);
    return;
  }
  if (text === "/contact" || text.startsWith("/contact ")) { if (!await featureEnabled(env, "contact")) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "📭 خاصية التواصل مع الأدمن معطلة حاليًا." }); return; } await handleContactAdmin(env, message, userId, text); return; }
  // /share — إعلان النسخة الثانية: النص أولًا، ثم الصورة، ثم سطر
  // الدعوة للنشر (طلب المستخدم 25 نوفمبر 2026).
  if (text === "/share") {
    await sendLinksContent(env, message.chat.id);
    return;
  }
  // /links — قائمة الروابط فقط، بلا إعلان ولا صورة (تصحيح المستخدم 4 ديسمبر ~07:23).
  if (text === "/links") {
    await sendLinksList(env, message.chat.id);
    return;
  }
  // /donate — نص التبرع حرفيًا (10 ديسمبر 2026). Placed BEFORE the
  // pro-user2 dispatch below, whose older generic /donate reply
  // (src/pro-user2.js handlers.donate, no payment links) is now
  // superseded by this canonical text — that handler is unreachable
  // for /donate and is left untouched.
  if (text === "/donate") {
    const user = known ?? await getUser(env, userId);
    await sendDonate(env, message.chat.id, user, message);
    return;
  }
  if (text === "/stopbroadcast") {
    await setOptOut(env, userId, true);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔕 تم تسجيل خروجك من الرسائل الجماعية. يمكنك العودة في أي وقت بأمر /startbroadcast." });
    return;
  }
  if (text === "/startbroadcast") {
    await setOptOut(env, userId, false);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔔 تم إعادة تسجيلك لاستقبال الرسائل الجماعية." });
    return;
  }
  if (text === "/cancel") {
    const user = known ?? await getUser(env, userId);
    if (user?.awaitingContact) { await saveUser(env, userId, { ...user, awaitingContact: undefined }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إلغاء رسالة التواصل مع الإدارة." }); return; }
    if (user?.certAwaiting) { await saveUser(env, userId, { ...user, certAwaiting: undefined }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إلغاء إدخال الرقم الكودي." }); return; }
    if (user?.getcodeStep) { await saveUser(env, userId, { ...user, getcodeStep: undefined, getcodeName: undefined, getcodeScreenshotAwaiting: undefined }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إلغاء الحصول على الرقم الكودي." }); return; }
    if (user?.getcodeScreenshotAwaiting) { await saveUser(env, userId, { ...user, getcodeScreenshotAwaiting: undefined }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إلغاء الحصول على الرقم الكودي." }); return; }
    if (user?.copticNameAwaiting) { await saveUser(env, userId, { ...user, copticNameAwaiting: undefined }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إلغاء كتابة الاسم بالقبطية." }); return; }
    if (user?.faqCertLevel || user?.faqLearnLevel) { await saveUser(env, userId, { ...user, faqCertLevel: undefined, faqLearnLevel: undefined }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إلغاء العملية الحالية." }); return; }
    if (user?.translateAwaiting) { await saveUser(env, userId, { ...user, translateAwaiting: undefined }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✅ تم إلغاء الترجمة." }); return; }
    if (user?.oralQuizEdit) {
      await saveUser(env, userId, { ...user, oralQuizEdit: undefined });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: ORAL_QUIZ_EDIT_CANCEL_TEXT });
      return;
    }
    if (user?.oralQuizBuild || user?.oralQuizEdit) {
      const keys = user.oralQuizBuild?.audioKey ? [user.oralQuizBuild.audioKey] : (Array.isArray(user.oralQuizBuild?.audioKeys) ? user.oralQuizBuild.audioKeys.filter(Boolean) : []);
      for (const key of keys) await deleteQuizAudio((payload) => storeCall(env, payload), key);
      await saveUser(env, userId, { ...user, oralQuizBuild: undefined, oralQuizEdit: undefined });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: ORAL_QUIZ_BUILD_CANCEL_TEXT });
      return;
    }
    if (user?.oralQuiz) { await saveUser(env, userId, { ...user, oralQuiz: undefined }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: ORAL_QUIZ_CANCEL_TEXT }); return; }
  }
  // ---- Batch 5 user features: quiz, favorites, my stats, recent, voice preference ----
  // v2 commands: /quiz keeps its old meaning-type behaviour; /quiz <type> adds the
  // two new types. /help, /lessons, /dailyquiz, /lang, /voiceonce,
  // /voicethree, /voicesettings are new.
  if (text === "/quiz" || text.startsWith("/quiz ")) {
    const arg = text.slice("/quiz".length).trim().toLowerCase();
    if (arg === "coptic" || arg === "english" || arg === "meaning") { await beginQuizV2(env, message.chat.id, arg); return; }
    if (arg) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "أنواع الاختبار: /quiz meaning أو /quiz coptic أو /quiz english" }); return; }
    await beginQuiz(env, message.chat.id); return;
  }
  if (text === "/dailyquiz") { await beginQuizV2(env, message.chat.id, dailyQuizType()); return; }
  if (text === "/help") { await sendHelp(env, message.chat.id); return; }
  if (text === "/cert1" || text === "/cert2") { await beginCertFlow(env, message.chat.id, userId, text === "/cert1" ? "0" : "1"); return; }
  if (text === "/finalexam1" || text === "/finalexam2") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: text === "/finalexam1" ? FINAL_EXAM_L1_TEXT : FINAL_EXAM_L2_TEXT }); return; }
  if (text === "/getcode") { await beginGetCodeFlow(env, message.chat.id, userId); return; }
  if (text === "/learnhere" || text === "/menu") { await sendRootMenus(env, message.chat.id, userId); return; }
  if (text === "/search") { await beginSearchMode(env, message.chat.id, userId); return; }
  if (text === "/app") {
    await telegram(env, "sendMessage", {
      chat_id: message.chat.id,
      text: "🌐 <b>تطبيق التعلم</b>\n\nدروس المستوى الأول والثاني في صفحة واحدة: الفيديو والصور والتدريب والامتحان.",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "🌐 فتح تطبيق التعلم", web_app: { url: LEARN_APP_URL } }]] },
    });
    return;
  }
  if (text === "/lang" || text.startsWith("/lang ")) {
    const arg = text.slice("/lang".length).trim().toLowerCase();
    if (arg === "ar" || arg === "en") { await setUserLang(env, userId, arg); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: arg === "en" ? "✅ Language set to English. /help" : "✅ تم ضبط اللغة على العربية. /help" }); return; }
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "الاستخدام: /lang ar أو /lang en" });
    return;
  }
  if (text === "/voiceonce") { await setVoiceRepeats(env, userId, 1); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔊 تم: النطق المُولَّد سيُرسل مرة واحدة. (الأصوات المسجلة تبقى كما هي.)" }); return; }
  if (text === "/voicethree") { await setVoiceRepeats(env, userId, 3); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔊 تم: النطق المُولَّد سيُرسل 3 مرات." }); return; }
  if (text === "/voicesettings") {
    const current = await voiceRepeatCount(env, message.chat.id);
    await telegram(env, "sendMessage", {
      chat_id: message.chat.id,
      text: `🔊 <b>إعدادات الصوت</b>\n\nالتكرار الحالي للنطق المُولَّد: <b>${current === 1 ? "مرة واحدة" : "3 مرات"}</b>\n(الأصوات البشرية المسجلة تبقى كما هي.)`,
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "1️⃣ مرة واحدة", callback_data: "nf|voice|1" }, { text: "3️⃣ 3 مرات", callback_data: "nf|voice|3" }]] },
    });
    return;
  }
  if (text === "/menuadmin" || text === "/importlearn" || text.startsWith("/importlearn ") || text === "/addmenu" || text.startsWith("/addmenu ") || text === "/addbutton" || text.startsWith("/addbutton ") || text === "/delmenu" || text.startsWith("/delmenu ") || text === "/delbutton" || text.startsWith("/delbutton ") || text === "/movebtn" || text.startsWith("/movebtn ") || text === "/addvideo" || text.startsWith("/addvideo ") || text === "/videolist" || text === "/delvideo" || text.startsWith("/delvideo ")) {
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⛔ هذا الأمر للأدمن فقط." });
    return;
  }
  if (text === "/retention" || text === "/ops") {
    if (!isAdmin(env, userId)) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⛔ هذا الأمر للأدمن فقط." }); return; }
    if (text === "/retention") {
      const data = await storeCall(env, { op: "retention" }).catch(() => null);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: retentionText(data), parse_mode: "HTML" });
      return;
    }
    const [analytics, errors] = await Promise.all([
      readAnalyticsReport(env).catch(() => null),
      readErrorLog(env).catch(() => []),
    ]);
    const started = BOT_STARTED_AT;
    const lastError = Array.isArray(errors) && errors[0] ? (errors[0].message ?? errors[0].error ?? String(errors[0]).slice(0, 200)) : null;
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: opsText({ uptime: formatUptime(Date.now() - started), records: records.length, searches: analytics?.searches ?? 0, errors: Array.isArray(errors) ? errors.length : 0, updatedAt: analytics?.updatedAt ?? null, lastError }), parse_mode: "HTML" });
    return;
  }
  if (text === "/fav" || text === "/⭐") {
    const last = lastLookup.get(String(message.chat.id));
    if (!last?.coptic) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⭐ ابحث عن كلمة أولًا ثم اضغط /fav لحفظها في مفضلتك." }); return; }
    const added = await addFavorite(env, userId, { word: last.coptic, meaning: last.meaning });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: added ? `⭐ تمت إضافة «${escapeHtml(last.coptic)}» إلى مفضلتك. اعرضها بـ /myfav` : "⭐ هذه الكلمة في مفضلتك بالفعل.", parse_mode: "HTML" });
    return;
  }
  if (text === "/myfav" || text.startsWith("/myfav ")) {
    const arg = text.slice("/myfav".length).trim();
    if (arg) { const removed = await removeFavorite(env, userId, arg); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: removed ? `🗑 حُذفت «${escapeHtml(arg.slice(0, 60))}» من المفضلة.` : "هذه الكلمة ليست في مفضلتك." }); return; }
    const favs = await userFavorites(env, userId);
    if (!favs.length) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "مفضلتك فارغة. ابحث عن كلمة ثم أرسل /fav لحفظها." }); return; }
    const lines = ["⭐ <b>كلماتك المفضلة</b>", "", ...favs.map((f) => `• <b>${escapeHtml(f.word)}</b> — ${escapeHtml(f.meaning ?? "")}\n  حذف: /myfav ${escapeHtml(f.word)}`)];
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: lines.join("\n").slice(0, 3800), parse_mode: "HTML" });
    return;
  }
  // Oral quiz — open to all students (30 Nov 2026, user order):
  // /oralquiz starts the quiz for the last opened lesson with quiz
  // data, else the trial lesson. The one-attempt gate still applies.
  if (text === "/oralquiz") {
    await startOralQuiz(env, message.chat.id, userId);
    return;
  }
  // Oral-quiz builder — admin-only (2026-11-29): a student typing
  // /addquiz gets no reply at all.
  if (text === "/addquiz") {
    return;
  }
  // Oral-quiz editor — admin-only (2026-11-29): a student typing
  // /editquiz gets no reply at all.
  if (text === "/editquiz") {
    return;
  }
  // Oral-quiz grades list — admin-only (2026-11-29): a student typing
  // /quizresults gets no reply at all.
  if (text === "/quizresults") {
    return;
  }
  // /resetcode — admin-only (2026-11-28): a student typing it gets no
  // reply at all.
  if (text === "/resetcode") {
    return;
  }
  if (text === "/mystats") { await sendMyStats(env, message.chat.id, userId, displayName(message.from)); return; }
  if (text === "/recent") {
    const history = await getUserHistory(env, userId);
    if (!history.length) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "لا توجد عمليات بحث محفوظة بعد." }); return; }
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: ["🕘 <b>آخر عمليات بحثك</b>", "", ...history.slice(0, 15).map((h) => `• ${escapeHtml(h.q)}`)].join("\n"), parse_mode: "HTML" });
    return;
  }
  if (text === "/voiceoff") { await saveUser(env, userId, { ...(known ?? await getUser(env, userId)) ?? {}, voiceOff: true }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔇 لن يُرسل النطق تلقائيًا مع نتائج البحث بعد الآن. للتشغيل: /voiceon" }); return; }
  if (text === "/voiceon") { const user = (known ?? await getUser(env, userId)) ?? {}; await saveUser(env, userId, { ...user, voiceOff: undefined }); await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🔊 سيعود إرسال النطق تلقائيًا مع نتائج البحث." }); return; }
  if (text === "/suggest" || text.startsWith("/suggest ")) {
    const suggestion = text.slice("/suggest".length).trim();
    if (!suggestion) {
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "💡 أرسل اقتراحك بهذا الشكل: /suggest الكلمة القبطية — المعنى (بالعربية أو الإنجليزية). سيُراجعها الأدمن ويضيفها للقاموس." });
      return;
    }
    const entry = await addSuggestion(env, userId, suggestion);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: entry ? "✅ تم استلام اقتراحك وسيُراجعه الأدمن قريبًا. شكرًا لمساهمتك!" : "⚠️ تعذّر حفظ الاقتراح حاليًا، جرّب لاحقًا." });
    return;
  }
  if (text === "/leaderboard") {
    const top = await leaderboardTop(env, 10);
    const lines = ["🏆 <b>لوحة المتصدرين</b>", ""];
    if (!top.length) lines.push("لا توجد نقاط مسجلة بعد. اكتب أي كلمة للبحث واكسب نقاطًا!");
    top.forEach(([id, e], i) => { lines.push(`${i + 1}. ${escapeHtml(String(e?.name ?? id).slice(0, 30))} — ${Number(e?.points ?? 0).toLocaleString("en-US")} نقطة${e?.streak > 1 ? ` (سلسلة ${e.streak} أيام)` : ""}`); });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: lines.join("\n").slice(0, 2000), parse_mode: "HTML" });
    return;
  }
  // Get-code screenshot (2026-11-28): after the code reply, the student
  // sends the WhatsApp screenshot back. It is OCR-verified FIRST: the
  // admin number showing as raw digits (unsaved), a missing/wrong code,
  // or a name that is not the uploading student's own (anti-cheat —
  // another student's screenshot, or the example image) are all
  // REJECTED with the single rejection text and the wait left open so
  // the student can re-send; any OCR problem fails open to the
  // activation below. Only an accepted screenshot confirms the
  // activation with their name + code from the just-completed session.
  // One shot: only the wait flag clears on receipt (the stored name+code
  // persist for returning users), so a later unrelated photo does not
  // repeat it. A photo without a completed get-code session falls
  // through to the normal handling below.
  if (message.photo) {
    const shotUser = await getUser(env, userId);
    if (shotUser?.getcodeScreenshotAwaiting && shotUser?.getcodeScreenshotName && shotUser?.getcodeScreenshotCode) {
      // A wait left open from before the screenshot step was hidden:
      // do not OCR or reject anything — finish with the code directly.
      if (!(await getCodeScreenshotStepEnabled(env))) {
        await saveUser(env, userId, { ...shotUser, getcodeScreenshotAwaiting: undefined, getcodeActivated: true });
        await setCodeRegistryEntry(env, resolveGetCodeRegistryKey(shotUser.getcodePhone ?? ""), shotUser.getcodeScreenshotName, shotUser.getcodeScreenshotCode);
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `مرحباً ${shotUser.getcodeScreenshotName}، الرقم الكودي الخاص بك هو ${shotUser.getcodeScreenshotCode}` });
        return;
      }
      const verdict = await verifyGetCodeScreenshot(env, message.photo[message.photo.length - 1]?.file_id, shotUser.getcodeScreenshotCode);
      if (verdict === "unsaved-number" || verdict === "no-code") {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: GET_CODE_SCREENSHOT_REJECT_TEXT });
        return;
      }
      // Activation (2026-11-28): ONLY an accepted screenshot marks the
      // student activated — the code is revealed from here on (a
      // fail-open accept counts too: the activation reply is the gate).
      // The registry entry is written NOW, not at macro-success time,
      // so a registry hit always means an activated student.
      await saveUser(env, userId, { ...shotUser, getcodeScreenshotAwaiting: undefined, getcodeActivated: true });
      // The registry entry is written NOW, not at macro-success time,
      // so a registry hit always means an activated student. The key
      // is resolved (canonical or folded) — ANY number syncs, so the
      // write is never skipped; the helper no-ops on an empty key.
      await setCodeRegistryEntry(env, resolveGetCodeRegistryKey(shotUser.getcodePhone ?? ""), shotUser.getcodeScreenshotName, shotUser.getcodeScreenshotCode);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `تم تفعيل اشتراكك عزيزنا ${shotUser.getcodeScreenshotName} والرقم الكودي الخاص بك هو: ${shotUser.getcodeScreenshotCode}` });
      return;
    }
  }
  // Oral-quiz editor (/editquiz): a voice message while the admin is in
  // the replace step IS the word's new single voice — validate it,
  // download it and overwrite the word's DO audio key. The correct
  // number is untouched (change it with «🔢 غيّر رقم الصح»).
  if (message.voice || message.audio) {
    const editUser = await getUser(env, userId);
    const edit = editUser?.oralQuizEdit;
    if (edit?.step === "voice") {
      if (!isAdmin(env, userId)) {
        await saveUser(env, userId, { ...editUser, oralQuizEdit: undefined });
      } else {
        const check = validateOralVoice(message.voice ?? message.audio);
        if (!check.ok) {
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: buildVoiceRejectedText(edit.word, check.reason) });
          return;
        }
        const bytes = await downloadTelegramVoice(env, (message.voice ?? message.audio).file_id, (method, payload) => telegram(env, method, payload));
        if (!bytes) {
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ ما قدرتش أنزّل الصوت — ابعته تاني." });
          return;
        }
        const store = (payload) => storeCall(env, payload);
        const record = await materializeQuizRecord(store, edit.lessonId);
        const word = record?.words?.find((w) => w.wordId === edit.wordId);
        if (!word) {
          await saveUser(env, userId, { ...editUser, oralQuizEdit: { ...edit, step: "word", wordId: null, word: null, correctSlot: null } });
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ الكلمة دي مبقتش موجودة — اختار كلمة تانية." });
          return;
        }
        const key = word.audio || quizAudioKey(edit.lessonId, edit.wordId);
        await saveQuizAudio(store, key, bytes);
        record.words = record.words.map((w) => (w.wordId === edit.wordId ? { ...w, audio: key } : w));
        await saveQuizData(store, edit.lessonId, record);
        await saveUser(env, userId, { ...editUser, oralQuizEdit: { ...edit, step: "word", wordId: null, word: null, correctSlot: null } });
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: editReplacedText(edit.word, edit.lessonTitle), reply_markup: buildWordPickerKeyboard(record.words) });
        return;
      }
    }
  }
  // Oral-quiz builder (/addquiz): a voice message while the admin is in
  // the voice step IS the word's single voice — validate it by metadata
  // (2–60 s, ≥ 1 KB), download it (getFile) and store it in the
  // UserStore DO as base64 (the Worker has no R2 write binding), then
  // ask which number is correct. The recording is never forwarded
  // anywhere. A voice in any other builder step falls through to the
  // quiz handling below.
  if (message.voice || message.audio) {
    const buildUser = await getUser(env, userId);
    const build = buildUser?.oralQuizBuild;
    if (build?.step && ORAL_QUIZ_BUILD_VOICE_STEPS.includes(build.step)) {
      if (!isAdmin(env, userId)) {
        await saveUser(env, userId, { ...buildUser, oralQuizBuild: undefined, oralQuizEdit: undefined });
      } else {
        const check = validateOralVoice(message.voice ?? message.audio);
        if (!check.ok) {
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: buildVoiceRejectedText(build.word, check.reason) });
          return;
        }
        const bytes = await downloadTelegramVoice(env, (message.voice ?? message.audio).file_id, (method, payload) => telegram(env, method, payload));
        if (!bytes) {
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ ما قدرتش أنزّل الصوت — ابعته تاني." });
          return;
        }
        const key = quizAudioKey(build.lessonId, build.wordId);
        await saveQuizAudio((payload) => storeCall(env, payload), key, bytes);
        await saveUser(env, userId, { ...buildUser, oralQuizBuild: { ...build, step: "correct", audioKey: key } });
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: buildCorrectPromptText(build.word), reply_markup: buildCorrectPickerKeyboard() });
        return;
      }
    }
  }
  // Oral quiz — open to all students (30 Nov 2026, user order): a voice
  // message while the user is waiting to record the current word IS the
  // student's pronunciation of that word — validate it by metadata
  // (2–60 s, ≥ 1 KB) and advance to the next word, or to the final
  // score. The recording is never kept or forwarded anywhere. A voice
  // sent before the poll is answered gets a hint instead of being
  // consumed (the poll must be answered first).
  if (message.voice || message.audio) {
    const quizUser = await getUser(env, userId);
    const quiz = quizUser?.oralQuiz;
    if (quiz?.awaiting === "poll") {
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "🗳 جاوب على الاستبيان الأول، وبعدين سجّل نطقك." });
      return;
    } else if (quiz?.awaiting === "record") {
      const lesson = await loadQuizLesson((payload) => storeCall(env, payload), quiz.lessonId);
      const words = lesson.words;
      const entry = words[quiz.wordIndex];
      if (!entry) {
        await saveUser(env, userId, { ...quizUser, oralQuiz: undefined });
        return;
      }
      const check = validateOralVoice(message.voice ?? message.audio);
      if (!check.ok) {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: quizRejectedText(entry.word, check.reason) });
        return;
      }
      const marks = [...(quiz.marks ?? [])];
      marks[quiz.wordIndex] = { poll: marks[quiz.wordIndex]?.poll ?? 0, record: 1 };
      const runningScore = quizScore(marks);
      const total = quizTotalMarks(words);
      const nextIndex = quiz.wordIndex + 1;
      // Shared cross-bot state (2026-11-29, keyed by the student's
      // CODE): the word is solved only now (poll + recording both done),
      // so save progress pointing at the NEXT word — another bot resumes
      // from there. Per-word Shafawy posting (user order, "هذا مهم جداً"):
      // POST the RUNNING score to the Sheet immediately, never waiting
      // for the quiz to end; the macro upserts by (code, lesson) and
      // recomputes the total, so repeated posts are safe. The last
      // word's post is the final post below (same score, idempotent).
      const identity = await resolveShafawyIdentity(env, quizUser, message);
      const code = identity.code ?? "";
      if (nextIndex < words.length) {
        if (code) await saveSharedQuizProgress((payload) => storeCall(env, payload), code, quiz.lessonId, { wordIndex: nextIndex, marks, score: runningScore, total });
        await queueQuizShafawyPost(env, ctx, quizUser, message, lesson, runningScore, total, userId);
        await sendQuizWord(env, message.chat.id, userId, quiz.attempt, nextIndex, marks, lesson);
        return;
      }
      await saveOralQuizResult((payload) => storeCall(env, payload), userId, quizUser.name ?? message.from?.first_name ?? "", quiz.lessonId, runningScore, total, marks);
      if (code) await saveSharedQuizDone((payload) => storeCall(env, payload), code, quiz.lessonId, { score: runningScore, total });
      await saveUser(env, userId, { ...quizUser, oralQuiz: undefined });
      patchRegisteredCache(userId, { oralQuiz: undefined });
      // Final Shafawy post: same final score as the last per-word post
      // would have carried — idempotent by upsert.
      await queueQuizShafawyPost(env, ctx, quizUser, message, lesson, runningScore, total, userId);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: quizFinalText(runningScore, total, marks, words, lesson.lessonTitle) });
      return;
    }
  }
  if (message.voice || message.audio) {
    const forwarded = await forwardIncomingVoice(env, message);
    const text = forwarded.ok
      ? "✅ تم إرسال الـVoice إلى مجموعة البوت الثاني."
      : forwarded.reason === "not_configured"
        ? "⚠️ لم تُربط مجموعة البوت الثاني بعد. أرسل /setarchive here داخل المجموعة أولًا."
        : `❌ تعذّر إرسال الـVoice إلى المجموعة: ${forwarded.reason}`;
    await telegram(env, "sendMessage", {
      chat_id: message.chat.id,
      text,
    });
    return;
  }
  // Batch 6 user features (self-contained module): games, GDPR, settings, etc.
  if (await proUser2.handle({ env, chatId: message.chat.id, userId, text, messageId: message.message_id })) return;
  // ---- ميزات القاموس الـ12 (src/features.js) — موصولة هنا قبل اعتراض الأوامر المجهولة ----
  // /copticname: bare → ask for the name; "/copticname <name>" answers at once.
  if (text === "/copticname" || text.startsWith("/copticname ")) {
    const arg = text.slice("/copticname".length).trim();
    if (arg) {
      const reply = copticNameReply(arg);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: reply ?? "⚠️ اكتب اسم صحيح بالعربي أو بالإنجليزي." });
      return;
    }
    const u = known ?? await getUser(env, userId);
    await saveUser(env, userId, { ...(u ?? {}), copticNameAwaiting: true });
    patchRegisteredCache(userId, { copticNameAwaiting: true });
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "✍️ اكتب اسمك بالعربي أو بالإنجليزي:" });
    return;
  }
  if (text === "/copticdate") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: copticDateNow(new Date()), parse_mode: "HTML" }); return; }
  if (text === "/alphabet") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: alphabetText() }); return; }
  if (text === "/letterstats") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: letterStatsText() }); return; }
  if (text === "/longest") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: longestText(), parse_mode: "HTML" }); return; }
  if (text === "/origins") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: originsText(), parse_mode: "HTML" }); return; }
  if (text === "/wordcount") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: wordCountText(), parse_mode: "HTML" }); return; }
  if (text === "/startswith" || text.startsWith("/startswith ")) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: startsWithText(text.slice("/startswith".length).trim()), parse_mode: "HTML" }); return; }
  if (text === "/similar" || text.startsWith("/similar ")) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: similarText(text.slice("/similar".length).trim()), parse_mode: "HTML" }); return; }
  if (text === "/translate" || text.startsWith("/translate ")) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: translateText(text.slice("/translate".length).trim()), parse_mode: "HTML" }); return; }
  if (text === "/vocab") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: vocabText(), parse_mode: "HTML" }); return; }
  if (text === "/guess" || text.startsWith("/guess ")) {
    const arg = text.slice("/guess".length).trim();
    const reply = arg === "انسحب" ? (handleGuessReply(userId, "انسحب") || "🏳️ ليس لديك جولة تخمين نشطة حالياً. ابدأ جديدة بـ /guess.") : startGuess(userId);
    await telegram(env, "sendMessage", { chat_id: message.chat.id, text: reply, parse_mode: "HTML" });
    return;
  }
  if (text.startsWith("/")) {
    await telegram(env, "sendMessage", {
      chat_id: message.chat.id,
      text: "اكتب الكلمة مباشرة للبحث أو استخدم /start للبدء.",
    });
    return;
  }
  if (text) {
    // Fresh read (not the registeredCache snapshot) so awaitingContact / awaitingName are never stale.
    const user = await getUser(env, userId);
    if (user?.awaitingContact) {
      await saveUser(env, userId, { ...user, awaitingContact: undefined });
      await deliverContactMessage(env, message, userId, text);
      return;
    }
    if (user?.awaitingName) {
      // FAQ first (9 Dec 2026): a question/intent typed instead of a
      // name must never be REGISTERED as the name — «يعني ايه مريم»,
      // «اشرح البوت دا» and «عايز اسمي» are all letters, so
      // isValidFullName alone would accept them. Answer the intent,
      // re-ask for the name (FIRST_TIME_TEXT), and STAY in the gate;
      // only a non-FAQ message is validated as a name below.
      // Exception: a bare name intent with no name in the message
      // («عايز اسمي») has no registered name to answer with, and its
      // normal reply (opening a copticNameAwaiting session) would
      // leave a stale session that hijacks the first message after
      // registration — the gate's own prompt already asks for the
      // name, so just re-send it.
      const gateFaq = matchFaq(text);
      if (gateFaq) {
        if (gateFaq.id === "name" && !gateFaq.name) {
          await telegram(env, "sendMessage", { chat_id: message.chat.id, text: FIRST_TIME_TEXT });
          return;
        }
        await dispatchFaqIntent(env, message, userId, user, gateFaq, ctx);
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: FIRST_TIME_TEXT });
        return;
      }
      if (!isValidFullName(text)) {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: NAME_RETRY_TEXT });
        return;
      }
      const name = text.replace(/\s+/gu, " ").trim();
      const completed = { ...user, name, awaitingName: undefined, registeredAt: new Date().toISOString() };
      await saveUser(env, userId, completed);
      await inBackground(ctx, pushUsers(env, [userSheetRow(userId, completed, message.from)]));
      await sendWelcome(env, message.chat.id, name);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: await buildCommandsHelpText(env, userId), parse_mode: "HTML", disable_web_page_preview: true });
      if (!isAdmin(env, userId)) {
        await notifyAdmins(env, `✅ أكمل التسجيل: <b>${escapeHtml(name)}</b> (🆔 <code>${escapeHtml(userId)}</code>)`);
      }
      return;
    }
    // Certificate code: the user tapped "الحصول على شهادة ..." and this
    // text is their code. The session STAYS open after each code (the
    // user may ask for more than one certificate) — it ends only when
    // they leave: /cancel, /menu, /start, or tapping another menu button.
    // Clearing it after one code sent every later code to the dictionary
    // search ("لا توجد نتائج لهذه الكلمة"), which is exactly the bug
    // reported 2026-11-09.
    if (user?.certAwaiting === "0" || user?.certAwaiting === "1") {
      await handleCertCode(env, message.chat.id, text, user.certAwaiting);
      return;
    }
    // Get-code flow: the user tapped "الحصول على الرقم الكودي" and this
    // text is their name (step "name") or their phone (step "phone").
    // Like the cert flow, it ends on /cancel, /menu, /start or another
    // menu tap — never by falling through to the dictionary search.
    if (user?.getcodeStep === "name" || user?.getcodeStep === "phone") {
      await handleGetCodeStep(env, message.chat.id, userId, text, user);
      return;
    }
    // /copticname: the user sent /copticname and this text is their name
    // (Arabic or English). One shot: the state clears after the reply,
    // so a later word searches the dictionary again.
    if (user?.copticNameAwaiting) {
      const reply = copticNameReply(text);
      if (!reply) {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ اكتب اسم صحيح بالعربي أو بالإنجليزي، أو /cancel للإلغاء." });
        return;
      }
      await saveUser(env, userId, { ...user, copticNameAwaiting: undefined });
      patchRegisteredCache(userId, { copticNameAwaiting: undefined });
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: reply });
      return;
    }
    // FAQ level choice: the user asked for a certificate / learning and
    // this text is their 1/2 answer. A valid choice enters the flow
    // (cert → beginCertFlow, learning → that level's lesson menu);
    // anything else re-sends the choice and the wait stays open.
    if (user?.faqCertLevel) {
      const level = parseFaqLevelChoice(text);
      if (level) {
        await saveUser(env, userId, { ...user, faqCertLevel: undefined });
        patchRegisteredCache(userId, { faqCertLevel: undefined });
        await beginCertFlow(env, message.chat.id, userId, level === "1" ? "0" : "1");
        return;
      }
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: FAQ_CERT_LEVEL_TEXT });
      return;
    }
    if (user?.faqLearnLevel) {
      const level = parseFaqLevelChoice(text);
      if (level) {
        await saveUser(env, userId, { ...user, faqLearnLevel: undefined });
        patchRegisteredCache(userId, { faqLearnLevel: undefined });
        await openReplyMenu(env, message.chat.id, userId, level === "1" ? "m_learn_l1" : "m_learn_l2");
        return;
      }
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: FAQ_LEARN_LEVEL_TEXT });
      return;
    }
    // /translate: the admin sent /translate and this text is their sentence.
    // Persistent session: the state stays set after the reply, so the next
    // message is translated too; it ends only on /cancel, /menu or /start.
    if (user?.translateAwaiting) {
      // Bare en/fr/de/ar inside the session switches the reverse (Coptic→)
      // target language instead of being translated as a word.
      const target = text.trim().toLowerCase();
      if (target === "en" || target === "fr" || target === "de" || target === "ar") {
        setReverseTarget(target);
        const label = { en: "الإنجليزي", fr: "الفرنسي", de: "الألماني", ar: "العربي" }[target];
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: `✅ تمام، الترجمة العكسية دلوقتي لل${label}. اكتب جملة بالقبطي.` });
        return;
      }
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: formatTranslation(text) });
      return;
    }
    // FAQ direct entry (4 Dec 2026, user order; src/faq.js): a student's
    // question takes him DIRECTLY into the thing — no «اكتب الأمر» anywhere.
    // Runs AFTER the first-time name gate and every open session above,
    // BEFORE the dictionary search below — so a question typed as a name,
    // a cert/get-code/copticname/translate answer, or a quiz reply is
    // never mistaken for an FAQ question. No match → current behavior.
    const faq = matchFaq(text);
    if (faq) {
      await dispatchFaqIntent(env, message, userId, user, faq, ctx);
      return;
    }
    // Emoji-only reply (4 Dec 2026, user order, Telegram only): a message
    // consisting ONLY of emoji(s) gets the Coptic word for that emoji as the
    // normal word card (option 1); an unmapped emoji gets the emoji mirrored
    // + the guide line (option 2). Runs AFTER the name gate and the FAQ
    // matcher above, BEFORE the dictionary search below — so a new user
    // sending an emoji first still gets the name prompt, and emoji + text
    // («سلام ❤️») is NOT emoji-only and searches normally. The parallel
    // search plan was prepared for the raw emoji text, so it must not be
    // used here — sendRecord resolves the mapped word directly, showing
    // the mapped meaning part first (homograph-safe: resolved by Coptic
    // spelling + meaning keyword, never by record id).
    const emojiOnly = parseEmojiOnly(text);
    if (emojiOnly) {
      const mapped = resolveEmojiWord(emojiOnly.normalized);
      if (mapped) {
        await sendRecord(env, message.chat.id, mapped.index, mapped.part, mapped.coptic, message.message_id);
      } else {
        await telegram(env, "sendMessage", { chat_id: message.chat.id, text: emojiFallbackReply(emojiOnly.emoji) });
      }
      return;
    }
    // ---- ميزات القاموس الجديدة (src/features.js — كلها من بيانات القاموس المرفقة الحقيقية) ----
    if (text === "/copticdate") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: copticDateNow(new Date()), parse_mode: "HTML" }); return; }
    if (text === "/alphabet") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: alphabetText() }); return; }
    if (text === "/letterstats") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: letterStatsText() }); return; }
    if (text === "/longest") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: longestText(), parse_mode: "HTML" }); return; }
    if (text === "/origins") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: originsText(), parse_mode: "HTML" }); return; }
    if (text === "/wordcount") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: wordCountText(), parse_mode: "HTML" }); return; }
    if (text.startsWith("/startswith ")) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: startsWithText(text.slice("/startswith ".length).trim()), parse_mode: "HTML" }); return; }
    if (text.startsWith("/similar ")) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: similarText(text.slice("/similar ".length).trim()), parse_mode: "HTML" }); return; }
    if (text.startsWith("/translate ")) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: translateText(text.slice("/translate ".length).trim()), parse_mode: "HTML" }); return; }
    if (text === "/vocab") { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: vocabText(), parse_mode: "HTML" }); return; }
    if (text === "/guess" || text.startsWith("/guess ")) {
      const arg = text.slice("/guess".length).trim();
      const reply = arg === "انسحب" ? handleGuessReply(userId, "انسحب") : startGuess(userId);
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: reply, parse_mode: "HTML" });
      return;
    }
    // ردّ لعبة التخمين: رسالة نصية عادية من مستخدم لديه جولة نشطة تُعالَج كإجابة أولًا.
    const guessReply = handleGuessReply(userId, text);
    if (guessReply) { await telegram(env, "sendMessage", { chat_id: message.chat.id, text: guessReply, parse_mode: "HTML" }); return; }
    // Batch 4: word blacklist (moderation) — blocked queries return no results.
    if (!isAdmin(env, userId) && await isBlacklistedWord(env, text)) {
      await telegram(env, "sendMessage", { chat_id: message.chat.id, text: "⚠️ لا تتوفر نتائج لهذا البحث حاليًا." });
      return;
    }
    const preparedSearch = searchPlanPromise ? await searchPlanPromise : null;
    if (preparedSearch) await preparedSearch();
    else await sendSearch(env, message.chat.id, text, 0, undefined, ctx, message.message_id);
  }
}

// ---------------------------------------------------------------------------
// Extra admin pack wiring: shares the worker's storage, Telegram and dictionary
// helpers so both files stay small and there is one source of truth.
// ---------------------------------------------------------------------------
let activeEnv = null;
const adminExtras = createAdminExtras({
  telegram,
  escapeHtml,
  storeCall,
  getUser,
  saveUser,
  bannedSet,
  readAnalyticsReport,
  readErrorLog,
  sendTextFile,
  logAdminAction,
  adminIds,
  driveConfig,
  callAppsScript,
  records,
  formatUptime,
  readMisses,
  flushMisses,
  clearMisses,
  cacheInfo,
  botVersion: BOT_VERSION,
  adminStatsOp: () => (activeEnv ? storeCall(activeEnv, { op: "adminStats" }).catch(() => ({})) : Promise.resolve({})),
});

const adminExtras2 = createAdminExtras2({
  telegram,
  escapeHtml,
  storeCall,
  getUser,
  bannedSet,
  readAnalyticsReport,
  readErrorLog,
  readMisses,
  flushMisses,
  sendTextFile,
  logAdminAction,
  adminIds,
  driveConfig,
  callAppsScript,
  records,
  formatUptime,
  getUserHistory,
  maintenanceOn,
  setMaintenance,
  customMaintenanceMessage,
  recentSearches,
  botVersion: BOT_VERSION,
});

const adminPro = createAdminPro({
  telegram, escapeHtml, storeCall, getUser, saveUser, bannedSet, readAnalyticsReport,
  readErrorLog, sendTextFile, logAdminAction, adminIds, driveConfig, callAppsScript,
  records, formatUptime, readMisses, flushMisses, cacheInfo, botVersion: BOT_VERSION,
  adminStatsOp: () => (activeEnv ? storeCall(activeEnv, { op: "adminStats" }).catch(() => ({})) : Promise.resolve({})),
  getUserHistory, maintenanceOn, setMaintenance, recentSearches,
});
// Batch 6: 2FA security gate, extra admin commands, extra user features.
// storeCall is wrapped so the modules call it with one arg (payload), matching
// their internal helpers; activeEnv is bound by the time any handler runs.
const boundStore = (payload) => storeCall(activeEnv, payload);
const security = createSecurity({ telegram, escapeHtml, storeCall: boundStore, isAdmin, adminIds, logAdminAction, notifyAdmins });
const proAdmin2 = createProAdmin2({ telegram, escapeHtml, storeCall: boundStore, getUser, saveUser, isAdmin, adminIds, logAdminAction, notifyAdmins, invalidateSettingsCache });
const proUser2 = createProUser2({ telegram, storeCall: boundStore, getUser, saveUser, isAdmin, notifyAdmins, sendTextFile });

const adminSuite = createAdminSuite({
  telegram, escapeHtml, storeCall, getUser, records, logAdminAction, adminIds, botVersion: BOT_VERSION, recentSearches,
});
// إلحاق أوامر الحزمة الجديدة بعد إنشائها (ADMIN_COMMANDS معلنة أعلى الملف قبل توفر adminSuite).
ADMIN_COMMANDS.push(...adminSuite.commandList);

// UI-visibility: admin can hide reply/inline buttons and commands from users.
ADMIN_COMMANDS.push(
  { command: "hidebutton", description: "إخفاء/إظهار أزرار المستخدمين (رد/inline/أوامر)" },
  { command: "hiddenbuttons", description: "قائمة الأزرار المخفية حاليًا" },
);

const HID_PANEL_ITEMS = [
  { id: "r_kb", kind: "text", match: "⌨️ الكيبورد القبطي", title: "زر رد: الكيبورد القبطي" },
  { id: "r_ct", kind: "text", match: "📞 تواصل مع الإدارة", title: "زر رد: تواصل مع الإدارة" },
  { id: "r_rnd", kind: "text", match: "🎲 كلمة عشوائية", title: "زر رد: كلمة عشوائية" },
  { id: "c_random", kind: "command", match: "random", title: "أمر: /random" },
  { id: "c_contact", kind: "command", match: "contact", title: "أمر: /contact" },
  { id: "c_keyboard", kind: "command", match: "keyboard", title: "أمر: /keyboard" },
  { id: "c_quiz", kind: "command", match: "quiz", title: "أمر: /quiz" },
  { id: "c_menu", kind: "command", match: "menu", title: "أمر: /menu" },
  { id: "c_dailyquiz", kind: "command", match: "dailyquiz", title: "أمر: /dailyquiz" },
  { id: "c_wod", kind: "command", match: "wod", title: "أمر: /wod" },
  { id: "c_learn", kind: "command", match: "learn", title: "أمر: /learn" },
  { id: "c_donate", kind: "command", match: "donate", title: "أمر: /donate" },
  { id: "c_about", kind: "command", match: "about", title: "أمر: /about" },
];
const HID_PROTECTED_COMMANDS = new Set(["start"]);

function hidItemState(item, hidden) {
  if (item.kind === "command") return (hidden?.command ?? []).includes(item.match);
  if (item.kind === "callback") return (hidden?.callback ?? []).includes(item.match);
  return (hidden?.text ?? []).includes(item.match);
}

function hiddenUiPanel(hidden) {
  const lines = [
    "👁 <b>إظهار/إخفاء الأزرار عن المستخدمين</b>",
    "",
    "اضغط أي زر أدناه لتبديل حالته (مخفي ↔ ظاهر). يُطبّق فورًا على كل المستخدمين العاديين؛ الأدمن دائمًا يرى كل شيء.",
    "",
  ];
  const rows = HID_PANEL_ITEMS.map((item) => {
    const isHidden = hidItemState(item, hidden);
    return [{ text: `${isHidden ? "🚫 مخفي" : "✅ ظاهر"} — ${item.title}`, callback_data: `hid|t|${item.id}` }];
  });
  rows.push([{ text: "🔄 تحديث", callback_data: "hid|refresh" }]);
  const total = (hidden?.text?.length ?? 0) + (hidden?.callback?.length ?? 0) + (hidden?.command?.length ?? 0);
  lines.push(`<b>المخفي حاليًا:</b> ${total} عنصر.`);
  lines.push("");
  lines.push("لإخفاء عنصر مخصص ليس في القائمة:");
  lines.push("• <code>/hidebutton text نص الزر</code> — زر رد أو inline بنفس النص");
  lines.push("• <code>/hidebutton callback البيانات</code> — زر inline حسب callback_data");
  lines.push("• <code>/hidebutton command الاسم</code> — أمر (مثال: /hidebutton command fav)");
  lines.push("للإظهار: <code>/showbutton</code> بنفس الصيغة. القائمة الكاملة: /hiddenbuttons");
  return { text: lines.join("\n"), reply_markup: { inline_keyboard: rows } };
}

async function handleHiddenUiCommand(env, chatId, userId, text) {
  if (!isAdmin(env, userId)) return;
  const m = /^\/(hidebutton|showbutton|hiddenbuttons)(?:\s+(.*))?$/us.exec(text);
  if (!m) return;
  const [, cmd, rawArgs] = m;
  if (cmd === "hiddenbuttons") {
    const h = await getHiddenUi(env, storeCall);
    const fmt = (arr, label) => (arr?.length ? `<b>${label}:</b>\n${arr.map((x) => `• <code>${escapeHtml(x)}</code>`).join("\n")}` : "");
    const body = [fmt(h.text, "أزرار حسب النص"), fmt(h.callback, "inline حسب callback_data"), fmt(h.command, "أوامر")].filter(Boolean).join("\n\n") || "لا توجد عناصر مخفية حاليًا.";
    await telegram(env, "sendMessage", { chat_id: chatId, text: `👁 <b>الأزرار المخفية</b>\n\n${body}`, parse_mode: "HTML" });
    return;
  }
  const args = (rawArgs ?? "").trim();
  if (!args) {
    const panel = hiddenUiPanel(await getHiddenUi(env, storeCall));
    await telegram(env, "sendMessage", { chat_id: chatId, text: panel.text, parse_mode: "HTML", reply_markup: panel.reply_markup });
    return;
  }
  const parts = args.split(/\s+/u);
  const kind = parts[0].toLowerCase();
  const match = parts.slice(1).join(" ");
  if (!["text", "callback", "command"].includes(kind) || !match) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "✏️ الصيغة: /hidebutton <text|callback|command> <القيمة>\nمثال: /hidebutton command fav" });
    return;
  }
  if (kind === "command" && HID_PROTECTED_COMMANDS.has(match.trim().toLowerCase().replace(/^\/+/, "").split(/\s+/u)[0])) {
    await telegram(env, "sendMessage", { chat_id: chatId, text: "⛔ لا يمكن إخفاء /start (ضروري لتشغيل البوت)." });
    return;
  }
  const force = cmd === "hidebutton";
  const res = await toggleHiddenUi(env, storeCall, kind, match, force);
  commandMenuReady.clear();
  await telegram(env, "sendMessage", { chat_id: chatId, text: res.ok ? (res.hidden ? `🚫 تم إخفاء: [${res.kind}] ${escapeHtml(res.key)}` : `✅ تم إظهار: [${res.kind}] ${escapeHtml(res.key)}`) : "❌ فشلت العملية." });
}

async function handleHiddenUiCallback({ env, callback }) {
  const chatId = callback.message?.chat?.id;
  const userId = callback.from?.id;
  if (!chatId || !isAdmin(env, userId)) {
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id }).catch(() => null);
    return;
  }
  const parts = String(callback.data ?? "").split("|");
  if (parts[1] === "t") {
    const item = HID_PANEL_ITEMS.find((x) => x.id === parts[2]);
    if (item) {
      await toggleHiddenUi(env, storeCall, item.kind, item.match, undefined);
      commandMenuReady.clear();
    }
  }
  const panel = hiddenUiPanel(await getHiddenUi(env, storeCall));
  // One acknowledgement per tap only: answering the same callback twice is
  // rejected by Telegram, so the blank answer is not repeated here.
  await telegram(env, "editMessageText", {
    chat_id: chatId,
    message_id: callback.message.message_id,
    text: panel.text,
    parse_mode: "HTML",
    reply_markup: panel.reply_markup,
  }).catch(() => null);
}

// Lesson media, served through the Worker (2026-11-13): the Drive download
// URL answers a Range request with a 303 redirect to another host, and
// media players in Telegram's webview fail on that — the direct usercontent
// URL works, but Drive also sends Content-Disposition: attachment, which
// some webviews refuse to play inline (video) or to render at all (images).
// So the app points its <video> and <img> tags here instead: the Worker
// forwards the client's Range header to Drive and streams the 200/206 back
// with clean headers (no redirect, no attachment disposition). Only the
// lesson media ids from src/lesson-media.json are served — a closed set,
// not an open proxy (videos + lesson photos + exam question images).
// Cost (user-approved 2026-11-13, "بطلب صغير"): one Worker request per
// Range fetch for video (initial load + buffering/seeks) — a handful per
// view; one per photo/image load. The user explicitly rejected the Drive
// preview iframe player, so there is no in-app player fallback.
const LESSON_MEDIA_IDS = new Set(lessonMedia.ids);

// Serialized background chain: fast-ack hands each update to ctx.waitUntil, but updates
// still execute one after another so message sequences (e.g. /record then a voice note)
// keep their state order.
let updateChain = Promise.resolve();

// Live code lookup (2026-11-13): the NAME attached to a code, read from the
// live «تجميع الرقم الكودي» sheet (gviz CSV, cached 5 min in the isolate
// since 11 Dec 2026 — user order: fewer sheet reads, less 429).
// This is only the name source for the greeting — it must NEVER decide
// exam eligibility (the sheet holds every registered student, so it would
// let a student skip ahead to an exam they have not earned; the form's
// own code list decides that — see /exam-pattern below).
const CODE_SHEET_CACHE_TTL_MS = 5 * 60 * 1000;
let codeSheetCache = null; // { fetchedAt, names: Map<code, name> }

export function resetCodeSheetCache() {
  codeSheetCache = null;
}

async function lookupCodeName(code) {
  const now = Date.now();
  if (codeSheetCache && now - codeSheetCache.fetchedAt < CODE_SHEET_CACHE_TTL_MS) {
    return codeSheetCache.names.get(code) ?? null;
  }
  let resp;
  try {
    resp = await fetch(`https://docs.google.com/spreadsheets/d/${GET_CODE_SHEET_ID}/gviz/tq?tqx=out:csv&sheet=code`, {
      headers: { "user-agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    if (codeSheetCache) return codeSheetCache.names.get(code) ?? null;
    throw new Error("sheet-unreachable");
  }
  if (!resp.ok) {
    if (codeSheetCache) return codeSheetCache.names.get(code) ?? null;
    throw new Error("sheet-unreachable");
  }
  const rows = parseCertCsv(await resp.text());
  const names = new Map();
  for (const row of rows) {
    const c = String(row[0] ?? "").trim();
    const n = String(row[1] ?? "").trim();
    if (!c || !n) continue;
    if (c === "الرقم الكودي" || n === "الاسم ثلاثي") continue; // header row
    if (!/[A-Za-z\u0600-\u06FF]/u.test(n)) continue; // junk row (no letter in the name)
    names.set(c, n);
  }
  codeSheetCache = { fetchedAt: now, names };
  return names.get(code) ?? null;
}

// The 12 lesson exam forms (from learn-app/exams.json). Only these may be
// fetched by /exam-pattern — the endpoint never fetches an arbitrary form.
const EXAM_FORM_IDS = new Set([
  "1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg",
  "1CFJ443YBu6a7oSBHV3vYQtkhJ8whTmKdTTWnf4fybkw",
  "12Sdfv6FQe7Lr7LcXI3PLrxsp1g6ieeZuS94cvEUIgJo",
  "1DAYdD2pdtifeChZP9ChBGo4UV9fdJMkX7cRkwQ7zA7Q",
  "1V8g6OpY12ewvSm2WEbJi2NFs1xu9bUg6AEaBSG0UYjU",
  "1Ag4v_pX0xzh7BlBGFbzeBeAfFe2fo2oh__RkAQw6DUg",
  "1bqoBpekkfa2_6oc-nwCdbOui5LDpRuVDCo7DaC1oi9o",
  "1MiFcNOZwsIAptfRrSjl29Cpccf7SHoaSFBtZCfC1mLc",
  "1ST9Nk2pWFjC_Sf_XfpW3wWgEaEq4gbT6r2fXN8mHqPc",
  "1hU9u45-62silHgZiehAneS0W7Ud6v-kpdEn9KkYYG78",
  "1ZABUJwB07YtSWAWwpbMFWKfAc8krqlomf3bP-MNFDyY",
  "1TF4YmrO2jIgdageOz-YOo9CAWMxheVd1MDnnFkp3vLU",
]);

const EXAM_PATTERN_CACHE_TTL_MS = 5 * 60 * 1000;
const examPatternCache = new Map(); // formId -> { fetchedAt, pattern, errorText }

export function resetExamPatternCache() {
  examPatternCache.clear();
}

async function fetchLiveExamPattern(formId) {
  const now = Date.now();
  const hit = examPatternCache.get(formId);
  if (hit && now - hit.fetchedAt < EXAM_PATTERN_CACHE_TTL_MS) return hit;
  const resp = await fetch(`https://docs.google.com/forms/d/${formId}/viewform`, {
    headers: { "user-agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(30000),
  });
  if (!resp.ok) throw new Error("form-unreachable");
  const found = extractCodePattern(await resp.text());
  if (!found) throw new Error("no-code-question");
  const entry = { fetchedAt: now, ...found };
  examPatternCache.set(formId, entry);
  return entry;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    countRequest(env, ctx, url.pathname);
    activeEnv = env;
    const speech = /^\/tts\/(\d{1,6})\.(?:mp3|ogg)$/u.exec(url.pathname);
    if (speech && (request.method === "GET" || request.method === "HEAD") && records[Number(speech[1])]) {
      return serveSpeech(request, ctx, env, Number(speech[1]));
    }
    if (request.method === "GET" && url.pathname === "/") {
      return new Response("Coptic dictionary bot is ready.", { status: 200 });
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        status: "ready",
        bot: "coptic-dictionary-bot",
        records: records.length,
        time: new Date().toISOString(),
        usersStore: Boolean(env.USERS),
        driveConfigured: Boolean(await driveConfig(env).catch(() => null)),
      });
    }
    // TEMPORARY diagnostic (29 Nov 2026): why the admin's quiz grade
    // did not reach the Shafawy sheet. REMOVE after the diagnosis.
    // Bearer <SHAFAWY_SHEET_SECRET>; returns no secret values.
    if (request.method === "GET" && url.pathname === "/__shafawy-debug") {
      if (!env.SHAFAWY_SHEET_SECRET || request.headers.get("authorization") !== `Bearer ${env.SHAFAWY_SHEET_SECRET}`) {
        return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
      }
      const adminQuiz = await getOralQuizResult((payload) => storeCall(env, payload), 813894692);
      let lastPost = null;
      try { lastPost = (await storeCall(env, { op: "get", key: "oral:shafawy-last-post:813894692" })).value ?? null; } catch { lastPost = null; }
      // User-approved restore (29 Nov ~06:35): the builder record for
      // L1_03 holds 1 word and shadows the bundled 4-word lesson. Delete
      // the DO record + its audio keys; the bundle (R2 audio) serves
      // again. ?restore=l1-03 only, Bearer-protected like the rest.
      if (url.searchParams.get("restore") === "l1-03") {
        const sc = (payload) => storeCall(env, payload);
        const before = await loadQuizData(sc, ORAL_QUIZ_LESSON_ID);
        let audioDeleted = 0;
        for (const w of (before?.words ?? [])) {
          const keys = w?.audio ? [w.audio] : (Array.isArray(w?.files) ? w.files : []);
          for (const key of keys) {
            if (typeof key === "string" && key.startsWith("oral:quiz-audio:")) {
              try { await sc({ op: "delete", key }); audioDeleted += 1; } catch { /* best effort */ }
            }
          }
        }
        await sc({ op: "delete", key: quizDataKey(ORAL_QUIZ_LESSON_ID) });
        const lesson = await loadQuizLesson(sc, ORAL_QUIZ_LESSON_ID);
        return Response.json({ ok: true, restored: true, beforeWords: (before?.words ?? []).map((w) => w.word), audioDeleted, lesson: lesson ? { title: lesson.lessonTitle, wordCount: lesson.words?.length ?? 0, words: (lesson.words ?? []).map((w) => w.word) } : null });
      }
      const flags = await featureFlags(env).catch(() => ({}));
      let lessonL1_03 = null;
      try {
        const lesson = await loadQuizLesson((payload) => storeCall(env, payload), "m_learn_l1_03");
        lessonL1_03 = lesson ? { title: lesson.lessonTitle, wordCount: lesson.words?.length ?? 0, words: (lesson.words ?? []).map((w) => w.word) } : null;
      } catch { lessonL1_03 = null; }
      return Response.json({ ok: true, urlSet: Boolean(env.SHAFAWY_SHEET_URL), secretSet: Boolean(env.SHAFAWY_SHEET_SECRET), pollerOn: flags?.poller === true, adminQuiz, lastPost, lessonL1_03 });
    }
    // Lesson media proxy (see LESSON_MEDIA_IDS): stream a lesson video or
    // photo from Drive with clean media headers. /video/<id> is kept for
    // older cached app builds; the app now uses /media/<id> for both.
    const media = /^\/(?:video|media)\/([A-Za-z0-9_-]+)$/u.exec(url.pathname);
    if (media && request.method === "GET") {
      if (!LESSON_MEDIA_IDS.has(media[1])) return new Response("Not found", { status: 404 });
      const upstreamHeaders = {};
      const range = request.headers.get("range");
      if (range) upstreamHeaders.range = range;
      let upstream;
      try {
        upstream = await fetch(`https://drive.google.com/uc?export=download&id=${media[1]}`, { headers: upstreamHeaders });
      } catch {
        return new Response("Media unavailable", { status: 502 });
      }
      const type = upstream.headers.get("content-type") ?? "";
      if (!upstream.ok || !(type.startsWith("video/") || type.startsWith("image/"))) {
        return new Response("Media unavailable", { status: 502 });
      }
      const out = new Headers();
      out.set("content-type", type);
      for (const name of ["content-length", "content-range", "accept-ranges"]) {
        const value = upstream.headers.get(name);
        if (value) out.set(name, value);
      }
      out.set("cache-control", "public, max-age=86400");
      return new Response(upstream.body, { status: upstream.status, headers: out });
    }
    // Get-code inside the web app (2026-11-13): the app POSTs {name, phone}
    // and the Worker forwards it to the bot's Apps Script web app (the same
    // generateAndStoreCode the bot's /getcode uses) and returns the code.
    // The browser cannot call the macro directly and read the answer (Apps
    // Script sends no CORS headers), so the Worker is the bridge. One
    // Worker request per lookup.
    if (request.method === "POST" && url.pathname === "/getcode") {
      let body = {};
      try { body = await request.json(); } catch { return Response.json({ ok: false, error: "bad-request" }, { status: 400 }); }
      const name = String(body.name ?? "").trim();
      const phone = String(body.phone ?? "");
      if (!name || !getCodePhoneValid(phone)) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      // Returning student (2026-11-28): already activated — the registry
      // has their code, so return it immediately with NO macro call and
      // NO screenshot step (same greeting as the bots). A registry-read
      // failure falls through to the macro path (the old flow).
      const entry = await getCodeRegistryEntry(env, resolveGetCodeRegistryKey(phone));
      if (entry) {
        return Response.json({ ok: true, code: entry.code, name: entry.name, whatsapp: buildGetCodeWhatsAppUrl(entry.code, entry.name), activated: true });
      }
      const cfg = await driveConfig(env).catch(() => null);
      const result = await getCodeFromMacro(name, phone, cfg?.url ?? null);
      if (!result.code) return Response.json({ ok: false, error: result.error || "macro-unreadable" }, { status: 502 });
      // Screenshot step hidden (16 Dec 2026): the same
      // getcode_screenshot switch as the Telegram bot also governs the
      // app. While it is off, the macro row is stored as before, the
      // shared registry entry is written at once, and the app shows
      // the code immediately. Turning the switch on restores the
      // screenshot screen in both places; /getcode-verify stays intact.
      if (!(await getCodeScreenshotStepEnabled(env))) {
        await setCodeRegistryEntry(env, resolveGetCodeRegistryKey(phone), name, result.code);
        return Response.json({ ok: true, code: result.code, name, activated: true });
      }
      return Response.json({ ok: true, code: result.code, whatsapp: buildGetCodeWhatsAppUrl(result.code, name) });
    }
    // Get-code screenshot verification inside the web app (2026-11-28):
    // the app POSTs {name, phone, code, imageBase64} after the student
    // uploads a screenshot of their WhatsApp chat. Same OCR rules as
    // the bots (verifyScreenshotOcr): reject when the admin number
    // shows as raw digits (unsaved) or the student's own code is
    // absent; no name check at all. Fail-open (no key / OCR error /
    // empty text / oversize) → accept. On accept the registry entry
    // is written (resolved key) so the bots recognize the student
    // instantly; on reject the app shows the single rejection text
    // and lets the student retry. Phones and codes are never logged.
    if (request.method === "POST" && url.pathname === "/getcode-verify") {
      let body = {};
      try { body = await request.json(); } catch { return Response.json({ ok: false, error: "bad-request" }, { status: 400 }); }
      const name = String(body.name ?? "").trim();
      const phone = String(body.phone ?? "");
      const code = String(body.code ?? "").trim();
      const imageBase64 = String(body.imageBase64 ?? "").replace(/\s/gu, "").replace(/^data:image\/[a-zA-Z]+;base64,/, "");
      if (!name || name.length > 60 || !getCodePhoneValid(phone) || !/^\d{6,10}$/u.test(code) || !imageBase64) {
        return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      }
      // The code must be the macro's deterministic code for this phone
      // (1234567 + last-8-digits — see src/getcode.js): /getcode-verify
      // trusts a client-sent code, so without this anyone could write an
      // arbitrary (phone, code) pair into the shared registry with a
      // blank image (fail-open accept). The legitimate app flow always
      // sends the code /getcode got from the macro, so it always matches.
      const foldedPhone = normalizeGetCodePhone(phone);
      const expectedCode = String(Number(foldedPhone.slice(-8)) + 1234567);
      if (code !== expectedCode) {
        return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      }
      // ~1.4M base64 chars ≈ 1 MB decoded — over the OCR limit, so
      // fail open without running OCR (same as verifyScreenshotOcr's
      // "skipped" for oversize).
      let verdict = "skipped";
      if (imageBase64.length <= 1400000) {
        try {
          const binary = atob(imageBase64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          verdict = (await verifyScreenshotOcr(bytes, code, String(env?.OCR_SPACE_API_KEY ?? "").trim())).verdict;
        } catch {
          verdict = "skipped";
        }
      }
      if (verdict === "unsaved-number" || verdict === "no-code") {
        return Response.json({ ok: false, error: "rejected" });
      }
      await setCodeRegistryEntry(env, resolveGetCodeRegistryKey(phone), name, code);
      return Response.json({ ok: true });
    }
    // Shared get-code registry (2026-11-28, cross-platform sync): the
    // other bots (WhatsApp, Messenger) read/write the same DO entries
    // through these endpoints — GET looks a phone up, POST stores a
    // name+code, DELETE removes one (for /resetcode). All three require
    // `Authorization: Bearer <GETCODE_REGISTRY_SECRET>`; without the
    // secret configured the endpoints reject — the registry is never
    // served unauthenticated. Phones and codes are never logged. One
    // Worker request per call. Telegram itself uses the in-process
    // helpers (no HTTP, no secret).
    if (url.pathname === "/getcode-registry") {
      if (!getCodeRegistryAuthOk(request, env)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
      if (request.method === "GET") {
        const phone = resolveGetCodeRegistryKey(url.searchParams.get("phone") ?? "");
        if (!phone) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
        const entry = await getCodeRegistryEntry(env, phone);
        if (!entry || !entry.code) return Response.json({ found: false });
        return Response.json({ found: true, name: entry.name, code: entry.code });
      }
      if (request.method === "POST") {
        let body = {};
        try { body = await request.json(); } catch { return Response.json({ ok: false, error: "bad-request" }, { status: 400 }); }
        const phone = resolveGetCodeRegistryKey(body.phone ?? "");
        const name = String(body.name ?? "").trim();
        const code = String(body.code ?? "").trim();
        if (!phone || !name || name.length > 60 || !/^\d{6,10}$/u.test(code)) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
        await setCodeRegistryEntry(env, phone, name, code);
        return Response.json({ ok: true });
      }
      if (request.method === "DELETE") {
        const phone = resolveGetCodeRegistryKey(url.searchParams.get("phone") ?? "");
        if (!phone) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
        await deleteCodeRegistryEntry(env, phone);
        return Response.json({ ok: true });
      }
      return Response.json({ ok: false, error: "bad-method" }, { status: 405 });
    }
    // /donate usage tracking (2026-12-10, user-approved 15-min digest):
    // this Worker only LOGS — a separate digest worker polls
    // GET /donate-hits?since=<last-seen-ms>. Both endpoints require
    // `Authorization: Bearer <GETCODE_REGISTRY_SECRET>` (the same Bearer
    // secret the other bots already hold for /getcode-registry); without
    // the secret configured they reject, exactly like /getcode-registry.
    //   POST /donate-hit {platform, event, code?, name?, detail?, ts?}
    //     → {ok:true} — appends one hit to the DO list `donate:hits`
    //     (capped at the last 1000). Sends CORS `*` (incl. an OPTIONS
    //     preflight) so the static donate page can beacon it from a
    //     browser. Bad platform/event → 400 bad-input; malformed JSON →
    //     400 bad-request; other methods → 405.
    //   GET /donate-hits?since=<unix-ms>
    //     → {hits:[{platform,event,code,name,detail,ts}, ...]} — entries
    //     with ts > since, oldest first (missing/invalid since → 0,
    //     i.e. all kept hits). No CORS: only the digest worker reads it.
    if (url.pathname === "/donate-hit") {
      const corsHeaders = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "authorization, content-type" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
      if (!getCodeRegistryAuthOk(request, env)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401, headers: { "access-control-allow-origin": "*" } });
      if (request.method !== "POST") return Response.json({ ok: false, error: "bad-method" }, { status: 405, headers: { "access-control-allow-origin": "*" } });
      let body = {};
      try { body = await request.json(); } catch { return Response.json({ ok: false, error: "bad-request" }, { status: 400, headers: { "access-control-allow-origin": "*" } }); }
      const hit = normalizeDonateHit(body);
      if (!hit) return Response.json({ ok: false, error: "bad-input" }, { status: 400, headers: { "access-control-allow-origin": "*" } });
      await appendDonateHit(env, hit);
      return Response.json({ ok: true }, { headers: { "access-control-allow-origin": "*" } });
    }
    if (url.pathname === "/donate-hits") {
      if (!getCodeRegistryAuthOk(request, env)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
      if (request.method !== "GET") return Response.json({ ok: false, error: "bad-method" }, { status: 405 });
      const since = Number(url.searchParams.get("since") ?? 0);
      const sinceMs = Number.isFinite(since) && since > 0 ? Math.floor(since) : 0;
      const hits = (await readDonateHits(env)).filter((hit) => Number(hit?.ts ?? 0) > sinceMs);
      return Response.json({ hits });
    }
    // he adds with /addquiz (and edits with /editquiz) on Telegram must
    // reach WhatsApp and Messenger. GET /quiz-data serves the SAME lesson
    // data Telegram serves — DO records only (the obsolete 3-file bundle
    // is never served) — authenticated with the registry secret (the same
    // Bearer both bots already hold). No lesson param -> the lesson list
    // (button visibility); ?lesson=<id> -> the full lesson with the
    // single audio per word inlined as base64 plus its correctSlot.
    // A missing lesson answers {ok:false, error:"no-lesson"}.
    // One Worker request per call.
    if (url.pathname === "/quiz-data") {
      if (!getCodeRegistryAuthOk(request, env)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
      if (request.method !== "GET") return Response.json({ ok: false, error: "bad-method" }, { status: 405 });
      const sc = (payload) => storeCall(env, payload);
      const lessonId = String(url.searchParams.get("lesson") ?? "").trim();
      if (!lessonId) {
        const lessons = await listQuizLessons(sc);
        return Response.json({ ok: true, lessons });
      }
      const lesson = await quizLessonForSync(sc, lessonId);
      if (!lesson) return Response.json({ ok: false, error: "no-lesson" });
      return Response.json({ ok: true, lesson });
    }
    // Shared cross-bot quiz state (2026-11-29, user order — the contract
    // WhatsApp + Messenger build against): progress + completion keyed by
    // the student's CODE, stored in this Worker's UserStore DO:
    //   oral:shared-progress:<code>:<lessonId>
    //     → { lessonId, wordIndex, marks, score, total, updatedAt }
    //       wordIndex is the NEXT word to solve (earlier words are done).
    //   oral:shared-done:<code>:<lessonId>
    //     → { lessonId, score, total, at }
    // Auth: `Authorization: Bearer <GETCODE_REGISTRY_SECRET>` (the same
    // Bearer both bots already hold for /quiz-data). No code → no shared
    // state: the caller falls back to per-platform state only.
    //   GET /quiz-progress?code=<code>&lesson=<lessonId>
    //     → { ok:true, found, completed:{score,total,at}|null,
    //         progress:{lessonId,wordIndex,marks,score,total,updatedAt}|null }
    //     found is true when either half exists. Read at quiz start:
    //     completed → block with the already-done text (admin exempt);
    //     else progress with wordIndex>0 → resume after the last solved
    //     word ("هنكمل من الكلمة رقم N"); else fresh.
    //   POST /quiz-progress  { code, lessonId, wordIndex, marks, score, total }
    //     → { ok:true, progress } — save after EACH solved word (poll +
    //       recording both done). marks is [{poll:0|1, record:0|1}, …].
    //   POST /quiz-done  { code, lessonId, score, total }
    //     → { ok:true, done } — mark completed at quiz end; also clears
    //       the progress record, so a later start blocks, never resumes.
    // Bad code/lesson/shape → { ok:false, error:"bad-input" } (400);
    // missing/wrong Bearer → { ok:false, error:"unauthorized" } (401).
    // One Worker request per call.
    if (url.pathname === "/quiz-progress") {
      if (!getCodeRegistryAuthOk(request, env)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
      const sc = (payload) => storeCall(env, payload);
      if (request.method === "GET") {
        const code = String(url.searchParams.get("code") ?? "").trim();
        const lessonId = String(url.searchParams.get("lesson") ?? "").trim();
        if (!code || !lessonId) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
        const state = await getSharedQuizState(sc, code, lessonId);
        return Response.json({ ok: true, found: Boolean(state.done || state.progress), completed: state.done, progress: state.progress });
      }
      if (request.method === "POST") {
        let body = {};
        try { body = await request.json(); } catch { return Response.json({ ok: false, error: "bad-request" }, { status: 400 }); }
        const code = String(body.code ?? "").trim();
        const lessonId = String(body.lessonId ?? "").trim();
        const wordIndex = Number(body.wordIndex);
        const marks = Array.isArray(body.marks) ? body.marks : null;
        const score = Number(body.score);
        const total = Number(body.total);
        if (!code || !lessonId || !Number.isInteger(wordIndex) || wordIndex < 0 || !marks || !Number.isFinite(score) || !Number.isFinite(total)) {
          return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
        }
        const progress = await saveSharedQuizProgress(sc, code, lessonId, { wordIndex, marks, score, total });
        if (!progress) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
        return Response.json({ ok: true, progress });
      }
      return Response.json({ ok: false, error: "bad-method" }, { status: 405 });
    }
    if (url.pathname === "/quiz-done") {
      if (!getCodeRegistryAuthOk(request, env)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
      if (request.method !== "POST") return Response.json({ ok: false, error: "bad-method" }, { status: 405 });
      let body = {};
      try { body = await request.json(); } catch { return Response.json({ ok: false, error: "bad-request" }, { status: 400 }); }
      const code = String(body.code ?? "").trim();
      const lessonId = String(body.lessonId ?? "").trim();
      const score = Number(body.score);
      const total = Number(body.total);
      if (!code || !lessonId || !Number.isFinite(score) || !Number.isFinite(total)) {
        return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      }
      const done = await saveSharedQuizDone((payload) => storeCall(env, payload), code, lessonId, { score, total });
      if (!done) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      return Response.json({ ok: true, done });
    }
    // Oral quiz inside the web app (2026-11-30, user order — the bots
    // already have it open to all students; the app must offer the same
    // quiz, same rules, same shared state by CODE):
    //   GET /quiz-app?code=<code>&lesson=<lessonId>
    //     → { ok, name, lesson: { lessonId, lessonTitle, words: [{ word, wordId, audio }] },
    //         completed, progress } — progress is the shared record, so a
    //         word solved in the app continues at the next word on the
    //         bots and vice versa.
    //   POST /quiz-app-answer { code, lessonId, wordIndex, chosen }
    //     → { ok, correct, correctSlot, feedback } — the pick verdict
    //       only; no state changes.
    //   POST /quiz-app-record { code, lessonId, wordIndex, chosen, duration, size }
    //     → { ok, correct, correctSlot, score, total, nextWordIndex,
    //         finished, finalText } — grades the pick, validates the
    //       recording, saves the shared progress (or completion on the
    //       last word) and POSTs the running Shafawy grade.
    // Code-authenticated, NOT Bearer: the app must never hold the
    // registry secret. A code is valid only when lookupCodeName finds
    // it in the live registration sheet (the same check /checkcode
    // uses) — a forged code gets 400 (sheet down: 502) and never sees
    // the audio. correctSlot NEVER leaves the Worker: the app asks for
    // the pick verdict and the Worker grades everything server-side.
    // The one-attempt gate applies with NO admin exemption in the app
    // (the app has no admin identity; the admin re-tests on the bots,
    // where the exemption works): shared done → already-done with the
    // score, no new attempt. The recording is validated by metadata
    // only (duration 2–60 s, size ≥ 1 KB) — the app sends duration +
    // size, never the audio bytes. One Worker request per call.
    if (url.pathname === "/quiz-app" || url.pathname === "/quiz-app-answer" || url.pathname === "/quiz-app-record") {
      const sc = (payload) => storeCall(env, payload);
      const appCodeIdentity = async (code) => {
        const c = String(code ?? "").trim();
        if (!/^\d{6,10}$/u.test(c)) return { error: "bad-code" };
        let name;
        try { name = await lookupCodeName(c); } catch { return { error: "sheet-unreachable" }; }
        if (!name) return { error: "bad-code" };
        return { code: c, name };
      };
      const appCodeError = (error) => Response.json({ ok: false, error }, { status: error === "sheet-unreachable" ? 502 : 400 });
      if (url.pathname === "/quiz-app") {
        if (request.method !== "GET") return Response.json({ ok: false, error: "bad-method" }, { status: 405 });
        const code = String(url.searchParams.get("code") ?? "").trim();
        const lessonId = String(url.searchParams.get("lesson") ?? "").trim();
        if (!code || !lessonId) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
        const id = await appCodeIdentity(code);
        if (id.error) return appCodeError(id.error);
        const lesson = await quizLessonForSync(sc, lessonId);
        if (!lesson) return Response.json({ ok: false, error: "no-lesson" });
        const state = await getSharedQuizState(sc, id.code, lessonId);
        if (state.done) {
          return Response.json({ ok: false, error: "already-done", score: state.done.score, total: state.done.total, text: quizAlreadyDoneText(lesson.lessonTitle, state.done.score, state.done.total) });
        }
        // correctSlot stays server-side: the words carry the audio only.
        const words = lesson.words.map((w) => ({ word: w.word, wordId: w.wordId, audio: w.audio }));
        return Response.json({ ok: true, name: id.name, lesson: { lessonId: lesson.lessonId, lessonTitle: lesson.lessonTitle, words }, completed: null, progress: state.progress });
      }
      let body = {};
      if (request.method !== "POST") return Response.json({ ok: false, error: "bad-method" }, { status: 405 });
      try { body = await request.json(); } catch { return Response.json({ ok: false, error: "bad-request" }, { status: 400 }); }
      const code = String(body.code ?? "").trim();
      const lessonId = String(body.lessonId ?? "").trim();
      const wordIndex = Number(body.wordIndex);
      const chosen = Number(body.chosen);
      if (!code || !lessonId || !Number.isInteger(wordIndex) || wordIndex < 0 || !Number.isInteger(chosen) || chosen < 0 || chosen > 2) {
        return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      }
      const id = await appCodeIdentity(code);
      if (id.error) return appCodeError(id.error);
      const lesson = await loadQuizLesson(sc, lessonId);
      if (!lesson?.words?.length) return Response.json({ ok: false, error: "no-lesson" });
      if (wordIndex >= lesson.words.length) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      const state = await getSharedQuizState(sc, id.code, lessonId);
      if (state.done) {
        // POST routes: a finished quiz is a blocked attempt (400), not a
        // state reply — the GET route above answers already-done with 200.
        return Response.json({ ok: false, error: "already-done", score: state.done.score, total: state.done.total, text: quizAlreadyDoneText(lesson.lessonTitle, state.done.score, state.done.total) }, { status: 400 });
      }
      const word = lesson.words[wordIndex];
      if (url.pathname === "/quiz-app-answer") {
        return Response.json({ ok: true, correct: chosen === word.correctSlot, correctSlot: word.correctSlot, feedback: quizPollFeedbackText(word.word, chosen, word.correctSlot) });
      }
      // /quiz-app-record: grades the pick + recording, saves the shared
      // progress (or completion on the last word) and POSTs the running
      // Shafawy grade — fire-and-forget, like the bots.
      const duration = Number(body.duration);
      const size = Number(body.size);
      if (!Number.isFinite(duration) || !Number.isFinite(size)) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      // The shared progress is the source of truth: a word already
      // solved returns the current state without re-posting; a skipped
      // word is a bad request.
      if (state.progress && wordIndex < state.progress.wordIndex) {
        return Response.json({ ok: true, alreadySolved: true, score: state.progress.score, total: state.progress.total, nextWordIndex: state.progress.wordIndex, finished: false });
      }
      if (state.progress && wordIndex > state.progress.wordIndex) {
        return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      }
      const check = validateOralVoice({ duration, file_size: size });
      if (!check.ok) {
        return Response.json({ ok: false, error: "invalid-recording", reason: check.reason, text: quizRejectedText(word.word, check.reason) });
      }
      const marks = [...(state.progress?.marks ?? [])];
      while (marks.length < wordIndex) marks.push({ poll: 0, record: 0 });
      marks[wordIndex] = { poll: chosen === word.correctSlot ? 1 : 0, record: 1 };
      const score = quizScore(marks);
      const total = quizTotalMarks(lesson.words);
      const nextWordIndex = wordIndex + 1;
      const finished = nextWordIndex >= lesson.words.length;
      if (finished) {
        const done = await saveSharedQuizDone(sc, id.code, lessonId, { score, total });
        if (!done) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      } else {
        const progress = await saveSharedQuizProgress(sc, id.code, lessonId, { wordIndex: nextWordIndex, marks, score, total });
        if (!progress) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      }
      const grade = buildShafawyGrade({ name: id.name, code: id.code, lessonTitle: lesson.lessonTitle, score, total, platform: "التطبيق" });
      await inBackground(ctx, (async () => {
        try {
          const sheetPost = await postShafawyGrade(env.SHAFAWY_SHEET_URL, env.SHAFAWY_SHEET_SECRET, grade);
          if (!sheetPost.ok) console.error("Shafawy grade post failed (app)", sheetPost.error, "lesson", lesson.lessonTitle);
          try { await storeCall(env, { op: "put", key: `oral:shafawy-last-post:app:${id.code}`, value: { at: new Date().toISOString(), ok: sheetPost.ok, error: sheetPost.error ?? null, row: sheetPost.row ?? null, lesson: lesson.lessonTitle } }); } catch { /* diagnostic only */ }
        } catch { /* the Sheet write never fails the quiz */ }
      })());
      return Response.json({ ok: true, correct: chosen === word.correctSlot, correctSlot: word.correctSlot, score, total, nextWordIndex, finished, finalText: finished ? quizFinalText(score, total, marks, lesson.words, lesson.lessonTitle) : null });
    }
    // Live code check for the greeting's name (see lookupCodeName): the
    // sheet only supplies the name — eligibility is the form's own list.
    if (request.method === "GET" && url.pathname === "/checkcode") {
      const code = String(url.searchParams.get("code") ?? "").trim();
      if (!/^\d{6,10}$/u.test(code)) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      let name = null;
      try { name = await lookupCodeName(code); } catch { return Response.json({ ok: false, error: "sheet-unreachable" }, { status: 502 }); }
      if (name === null) return Response.json({ ok: false });
      return Response.json({ ok: true, name });
    }
    // Live exam pattern (2026-11-13): the teacher's sequencing lives in
    // the Google Forms themselves — each form's code question only allows
    // the codes of students eligible for THAT exam (a student cannot enter
    // exam 2 before exam 1), and the teacher updates those lists. The
    // app's baked exams.json goes stale between deploys, so when the
    // local check fails the gate asks here for the form's CURRENT pattern
    // and checks against it. One Worker request per live check, cached
    // 5 min per form in the isolate. Only the 12 lesson exam forms.
    if (request.method === "GET" && url.pathname === "/exam-pattern") {
      const formId = String(url.searchParams.get("formId") ?? "");
      if (!EXAM_FORM_IDS.has(formId)) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      let entry;
      try { entry = await fetchLiveExamPattern(formId); } catch { return Response.json({ ok: false, error: "form-unreachable" }, { status: 502 }); }
      return Response.json({ ok: true, pattern: entry.pattern, errorText: entry.errorText });
    }
    // Certificate in the web app (2026-11-13): GET /cert?code=<code>&level=1|2
    // reuses the bot's lookupCertificate (same sheets, same logic) and
    // returns the certificate image bytes with clean headers, or JSON
    // {ok:false, text} when the code is not found or the exams are
    // incomplete. One Worker request per lookup; the image download is a
    // subrequest inside it.
    if (request.method === "GET" && url.pathname === "/cert") {
      const code = String(url.searchParams.get("code") ?? "").trim();
      const level = url.searchParams.get("level");
      if (!/^\d{6,10}$/u.test(code) || (level !== "1" && level !== "2")) return Response.json({ ok: false, error: "bad-input" }, { status: 400 });
      const result = await lookupCertificate(code, level === "1" ? "0" : "1");
      if (result.kind === "photo" && result.bytes) {
        const headers = new Headers();
        headers.set("content-type", result.contentType || "image/jpeg");
        // attachment, not inline: this URL is the download link, and the
        // webview ignores the download attribute on a blob link (see the
        // app's share button) — the file must arrive as a download.
        headers.set("content-disposition", `attachment; filename="${result.fileName || "certificate"}"`);
        headers.set("cache-control", "public, max-age=86400");
        return new Response(result.bytes, { headers });
      }
      // A found student who has not finished the exams comes back as a
      // photo-by-URL (an icon) with a caption — the app shows the caption
      // as plain text (tags and line breaks flattened).
      const plainText = (s) => String(s ?? "").replace(/<[^>]*>/gu, "").replace(/\s*\n\s*/gu, " ").trim();
      if (result.kind === "photo" && result.url) return Response.json({ ok: false, kind: "text", text: plainText(result.caption) });
      if (result.kind === "text") return Response.json({ ok: false, kind: "text", text: plainText(result.text) });
      if (result.kind === "error") return Response.json({ ok: false, kind: "error", text: result.text });
      return Response.json({ ok: false, kind: "not-found", text: "الرقم الكودي غير صحيح." });
    }
    // Public read-only API for external consumers (admin-issued keys, 120 req/min per key).
    if (request.method === "GET" && url.pathname === "/api/dictionary") {
      const key = url.searchParams.get("key") ?? "";
      const q = url.searchParams.get("q") ?? "";
      const jsonHeaders = { "content-type": "application/json; charset=utf-8" };
      if (!key || !(await validApiKey(env, key))) {
        return new Response(JSON.stringify({ ok: false, error: "invalid or missing api key" }), { status: 403, headers: jsonHeaders });
      }
      if (!apiKeyAllowed(key)) {
        return new Response(JSON.stringify({ ok: false, error: "rate limit exceeded (120/min per key)" }), { status: 429, headers: jsonHeaders });
      }
      const candidates = (localDictionaryCandidates(q, 10).candidates ?? []).map((c) => ({ row: c.row, values: c.values }));
      return new Response(JSON.stringify({ ok: true, query: q, count: candidates.length, results: candidates }), { status: 200, headers: jsonHeaders });
    }

    if (request.method === "POST" && url.pathname === "/voice-drive") {
      // The compress-voice Action reports the Drive link of a compressed recording.
      if (!env.CALLBACK_SECRET || !sameSecret(request.headers.get("x-callback-secret") ?? "", env.CALLBACK_SECRET)) {
        return new Response("Forbidden", { status: 403 });
      }
      const body = await request.json().catch(() => null);
      const id = Number(body?.id);
      const fileId = String(body?.fileId ?? "");
      if (!Number.isInteger(id) || !fileId || !body?.drive) return new Response("Bad request", { status: 400 });
      const result = await storeCall(env, {
        op: "voicedrive",
        id,
        fileId,
        drive: { url: body.drive.url ?? null, fileId: body.drive.fileId ?? null, at: new Date().toISOString() },
      });
      return Response.json(result ?? { ok: true });
    }

    // One-off admin migration tool for the WhatsApp port (2026-11-15):
    // exports the admin-recorded human voices (stored in the Durable
    // Object as voiceid:<wordId>) so they can be downloaded and served
    // by the WhatsApp bot, where Telegram file_ids are not portable.
    // Guarded by CALLBACK_SECRET as a ?secret= query param; the secret,
    // file ids and bytes are never logged. Remove these routes once the
    // migration is done.
    if (request.method === "GET" && url.pathname === "/export-voices") {
      if (!env.CALLBACK_SECRET || !sameSecret(url.searchParams.get("secret") ?? "", env.CALLBACK_SECRET)) {
        return Response.json({ ok: false }, { status: 403 });
      }
      const result = await storeCall(env, { op: "voiceIds" });
      const voices = (Array.isArray(result?.ids) ? result.ids : [])
        .map((id) => ({ id: Number(id) }))
        .filter((entry) => Number.isFinite(entry.id));
      return Response.json({ ok: true, voices });
    }
    const exportVoice = /^\/export-voice\/(\d+)$/u.exec(url.pathname);
    if (request.method === "GET" && exportVoice) {
      if (!env.CALLBACK_SECRET || !sameSecret(url.searchParams.get("secret") ?? "", env.CALLBACK_SECRET)) {
        return Response.json({ ok: false }, { status: 403 });
      }
      const id = Number(exportVoice[1]);
      const files = await storeCall(env, { op: "voiceFiles", ids: [id] });
      const fileId = files?.files?.[String(id)] ?? null;
      if (!fileId) return Response.json({ ok: false, error: "not-found" }, { status: 404 });
      const info = await telegram(env, "getFile", { file_id: fileId });
      const filePath = info?.ok ? info.result?.file_path : null;
      if (!filePath) return Response.json({ ok: false, error: "unavailable" }, { status: 502 });
      let upstream;
      try {
        upstream = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`, { signal: AbortSignal.timeout(30000) });
      } catch {
        return Response.json({ ok: false, error: "unavailable" }, { status: 502 });
      }
      if (!upstream.ok) return Response.json({ ok: false, error: "unavailable" }, { status: 502 });
      const headers = new Headers();
      headers.set("content-type", "audio/ogg");
      headers.set("content-disposition", `attachment; filename="${id}.ogg"`);
      return new Response(upstream.body, { headers });
    }

    if (request.method === "POST" && url.pathname === "/__learn-import") {
      if (!env.LEARN_IMPORT_SECRET || !sameSecret(request.headers.get("x-learn-import-secret") ?? "", env.LEARN_IMPORT_SECRET)) {
        return new Response("Forbidden", { status: 403 });
      }
      const body = await request.json().catch(() => null);
      const menus = normalizeMenus(body?.menus);
      if (!menus.menus.length) return new Response("No menus", { status: 400 });
      // Merge, do not replace: a full replace here used to wipe every other
      // menu (m_video, the admin's custom menus, the /importlearn lessons).
      // Incoming menus replace same-id ones; everything else is preserved.
      const merged = mergeMenus(await loadMenus(env), menus.menus);
      await storeCall(env, { op: "put", key: MENUS_KEY, value: merged });
      invalidateAllCaches();
      return Response.json({ ok: true, menus: merged.menus.length, buttons: merged.menus.reduce((n, m) => n + m.buttons.length, 0) });
    }

    if (request.method === "POST" && url.pathname === "/__setup") {
      if (!env.TELEGRAM_BOT_TOKEN || !env.WEBHOOK_SECRET ||
          request.headers.get("x-setup-secret") !== env.WEBHOOK_SECRET) {
        return new Response("Forbidden", { status: 403 });
      }
      const result = await telegram(env, "setWebhook", {
        url: `${url.origin}/webhook`,
        secret_token: env.WEBHOOK_SECRET,
        // poll_answer must be listed: the oral quiz vote arrives as a
        // poll_answer update, and Telegram only delivers the types listed
        // here to the webhook (2026-11-29 — the /__setup list without it
        // would silently break the quiz vote on webhook mode).
        allowed_updates: ["message", "callback_query", "inline_query", "poll_answer"],
      });
      return Response.json(result, { status: result.ok ? 200 : 502 });
    }

    if (request.method !== "POST" || url.pathname !== "/webhook") {
      return new Response("Not found", { status: 404 });
    }
    if (!env.TELEGRAM_BOT_TOKEN || !env.WEBHOOK_SECRET ||
        request.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET) {
      return new Response("Forbidden", { status: 403 });
    }

    try {
      const t0 = Date.now();
      const update = await request.json();
      // Fast-ack: answer Telegram 200 immediately and keep processing the update in the
      // background (ctx.waitUntil). Without this, Telegram waits for the whole voice
      // pipeline (fetch/repeat/upload) before seeing 200 and delays/retries the update.
      // Updates still run in arrival order (serialized chain) so dependent messages
      // (for example /record then a voice note) keep their state sequence.
      // Tests call fetch without a Workers ctx, so there we still await to keep them deterministic.
      if (ctx?.waitUntil) {
        const done = updateChain.then(() => handleUpdate(update, env, ctx)).catch((error) => {
          logError(env, error, { where: "webhook" });
          console.error("Webhook update failed", error instanceof Error ? error.message : "unknown error");
        });
        updateChain = done;
        ctx.waitUntil(done);
        console.log(JSON.stringify({ ev: "webhook-ack", kind: update.inline_query ? "inline" : update.callback_query ? "callback" : "message", update_id: update.update_id ?? null }));
        return new Response("ok", { status: 200 });
      }
      await handleUpdate(update, env, ctx);
      // Pro feature: structured request logging (duration + update type).
      const durMs = Date.now() - t0;
      const kind = update.inline_query ? "inline" : update.callback_query ? "callback" : update.message ? "message" : "other";
      console.log(JSON.stringify({ ev: "webhook", kind, update_id: update.update_id ?? null, dur_ms: durMs }));
      return new Response("ok", { status: 200 });
    } catch (error) {
      logError(env, error, { where: "webhook" });
      console.error("Webhook update failed", error instanceof Error ? error.message : "unknown error");
      // Return 200 so Telegram does not retry a malformed update indefinitely.
      return new Response("ok", { status: 200 });
    }
  },

  // Keep-warm cron (2026-11-12): the first message after idle pays a cold
  // start (fresh isolate + module evaluation incl. the dictionary JSON), so
  // text and voice arrive together late. A scheduled tick every 5 minutes
  // keeps an isolate warm. Since 2026-11-13 the tick also runs the learn
  // auto-sync check (maybeAutoImportLearn): one DO read per tick, and
  // Telegram work only when the Sheet actually changed. It does not make
  // cold starts literally impossible (Cloudflare may still start a fresh
  // isolate in another region), it makes them rare.
  async scheduled(event, env, ctx) {
    await maybeAutoImportLearn(env, ctx);
    // KHMI_NOFICATION watch: a new device registration sends the admin a
    // message. Never breaks the tick: the check returns a status, it never throws.
    try { await checkKhmiNotifications(env); } catch { /* the next tick retries */ }
    // Poller guard: while polling is the delivery path, a webhook must not
    // stay registered (getUpdates returns nothing while one is set). A manual
    // setup_webhook run is undone here within one tick; pending updates are
    // never dropped.
    try {
      const flags = await featureFlags(env).catch(() => ({}));
      if (flags?.poller === true) {
        const info = await telegram(env, "getWebhookInfo", {});
        if (info?.ok && info.result?.url) {
          await telegram(env, "deleteWebhook", { drop_pending_updates: false });
          console.log("Poller guard: removed a re-registered webhook; polling resumes");
        }
        // Self-heal: if the alarm loop ever died (a crash before the
        // reschedule, a deploy with no alarm pending), restart it within
        // one 5-minute tick. pollkick is a no-op while the loop is alive.
        await storeCall(env, { op: "pollkick" }).catch(() => null);
      }
    } catch { /* the guard must never break the tick */ }
  },
};
