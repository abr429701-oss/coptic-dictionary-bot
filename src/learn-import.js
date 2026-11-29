// src/learn-import.js — bulk lesson importer for the "learn" levels.
//
// The admin runs /importlearn in the bot (see handleImportLearn in
// src/index.js). ONE run imports EVERYTHING: the command answers
// immediately, then the import continues in the background (ctx.waitUntil)
// until all pending files are done, and the admin gets a completion
// message. The importer reads NO sheet at runtime: the frozen manifest
// (src/learn-manifest.js) holds the lessons, and each Drive file is
// downloaded once from its public link, uploaded to Telegram once, and the
// Telegram file_id is stored in the Durable Object (key learn-import:v1).
// User taps afterwards only ever touch Telegram file_ids / URL buttons —
// never the Sheet and never Drive.
//
// Menus: only the two level menus (m_learn_l1, m_learn_l2). Each lesson has
// ONE button (kind "lesson", label = lesson name); tapping it sends the
// WHOLE lesson at once, items in manifest order (L1: video → oral photo →
// exam link; L2: video → summary photo → exercise text → exam link).
// Telegram has no single message that holds a video + a photo + long text
// + a link, so one tap sends the lesson as consecutive messages in that
// order. A lesson button appears only once ALL its items are ready.
//
// This module holds the pure logic (no index.js imports) so it is unit
// testable without the Worker. The orchestration (storeCall round trips,
// the Telegram progress messages, the actual lesson send) lives in
// src/index.js.
import { normalizeMenus, cleanButtonLabel } from "./menu-builder.js";
import { LEARN_LEVELS } from "./learn-manifest.js";

export const LEARN_IMPORT_KEY = "learn-import:v1";
export const LEARN_MENU_PREFIX = "m_learn_";

// Level 1 only: the exact registration text the "الحصول على الرقم الكودي"
// button sends (verbatim, as dictated 2026-11-09 — phone number, Apps
// Script link and the "201207829388+" note included). 542 chars, under
// the 1000-char cap for stored button text.
export const LEARN_GET_CODE_TEXT = `علشان تجيب الرقم الكودي الخاص بيك وتعرف تدخل الامتحانات على مدار الدورة... 

أولاً هتسجل الرقم ده (+201207829388) في جهات اتصالك. 

ثانياً هتدخل تكتب اسمك ثلاثي مضبوط ورقمك مضبوط على الرابط ده: https://script.google.com/macros/s/AKfycbz68tq_KXu_1ZV0pB1s0NidWhnTli3zG0k_8rjFQWhp/exec

وبعدين هتضغط على عبارة احصل عليه، اللي هتظهرلك بعد ما تكتب اسمك ورقمك وبعد الضغط هيوجهك مباشرة برسالة على الواتساب فيها الرقم الكودي الخاص بيك.

ملاحظة هامة جداً:
يجب تسجيل الرقم (201207829388+) في جهات اتصالك قبل الدخول على الرابط.`;
// Final-exam buttons (2026-11-29): one per level, right after the last
// lesson button (Level 1: «المراجعة النهائية الرابعة»; Level 2:
// «المراجعة النهائية الثانية») and before the certificate button.
// Tapping one sends the exam link text (the user's exact wording and
// links). The buttons live in buildLearnMenus (code), not in the
// manifest — the manifest is regenerated from the Sheet and would wipe
// a hand-added entry.
export const FINAL_EXAM_L1_BUTTON = "الامتحان النهائي المستوى الأول";
export const FINAL_EXAM_L2_BUTTON = "الامتحان النهائي المستوى الثاني";
export const FINAL_EXAM_L1_COMMAND = "/finalexam1";
export const FINAL_EXAM_L2_COMMAND = "/finalexam2";
export const FINAL_EXAM_L1_TEXT = "يمكن الدخول على الامتحان النهائي للمستوى الأول عن طريق هذا الرابط: https://is.gd/bAORp1";
export const FINAL_EXAM_L2_TEXT = "يمكن الدخول على الامتحان النهائي للمستوى الثاني عن طريق هذا الرابط: https://is.gd/KJUjDl";

// Telegram Bot API refuses file uploads over 50MB; every manifest file is
// under 21MB, but the guard stays so a future file fails loudly, not silently.
export const LEARN_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export const LEARN_DRIVE_MIME = { video: "video/mp4", photo: "image/jpeg" };

// ---------------------------------------------------------------------------
// Manifest helpers
// ---------------------------------------------------------------------------

// "m_learn_l1_03" + "video" -> "m_learn_l1_03:video" (import-state key).
export function learnItemKey(lessonId, itemKey) {
  return `${lessonId}:${itemKey}`;
}

// "m_learn_l1_03" -> "b_learn_l1_03" (the single lesson button on the level menu).
export function learnLessonButtonId(lessonId) {
  return `b_${String(lessonId).slice(2)}`;
}

// Upload items only (video/photo). Text exercises and Forms URLs need no
// upload and are always ready.
export function learnUploadItems(levels = LEARN_LEVELS) {
  const items = [];
  for (const level of levels) {
    for (const lesson of level.lessons) {
      for (const item of lesson.items) {
        if (item.kind === "video" || item.kind === "photo") {
          items.push({
            key: learnItemKey(lesson.id, item.key),
            lessonId: lesson.id,
            levelId: level.id,
            kind: item.kind,
            itemKey: item.key,
            driveId: item.driveId,
            label: item.label,
            title: lesson.title,
          });
        }
      }
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// Import state (stored in the Durable Object under LEARN_IMPORT_KEY)
// ---------------------------------------------------------------------------

export function emptyImportState() {
  return { version: 1, stateVersion: 2, startedAt: null, updatedAt: null, items: {}, manifestHash: "", importRunningSince: "" };
}

// A stored import state is trusted only when it was written by the
// driveId-aware importer (stateVersion 2): its entries carry the Drive file
// each file_id came from, so a manifest change can be detected precisely.
// Older states (no stateVersion) predate that bookkeeping — their file_ids
// cannot be matched to Drive files, so the next run re-imports everything
// once instead of trusting keys that may have shifted (a deleted lesson
// renumbers the ones after it).
export function isImportStateTrusted(state) {
  return state?.stateVersion === 2;
}

// Coerce any stored value into a valid state; entries for items that are not
// in the manifest are dropped, unknown statuses become pending.
export function normalizeImportState(value, levels = LEARN_LEVELS) {
  const state = emptyImportState();
  if (!value || typeof value !== "object") return state;
  if (typeof value.startedAt === "string") state.startedAt = value.startedAt;
  if (typeof value.updatedAt === "string") state.updatedAt = value.updatedAt;
  if (typeof value.manifestHash === "string") state.manifestHash = value.manifestHash;
  if (typeof value.importRunningSince === "string") state.importRunningSince = value.importRunningSince;
  // A stored state without a stateVersion is version 0: untrusted (see
  // isImportStateTrusted). A fresh state from emptyImportState is version 2.
  state.stateVersion = typeof value.stateVersion === "number" ? value.stateVersion : 0;
  const known = new Set(learnUploadItems(levels).map((item) => item.key));
  const raw = value.items && typeof value.items === "object" ? value.items : {};
  for (const [key, entry] of Object.entries(raw)) {
    if (!known.has(key) || !entry || typeof entry !== "object") continue;
    const status = entry.status === "done" || entry.status === "failed" ? entry.status : "pending";
    state.items[key] = {
      status,
      fileId: typeof entry.fileId === "string" ? entry.fileId : "",
      fileUniqueId: typeof entry.fileUniqueId === "string" ? entry.fileUniqueId : "",
      driveId: typeof entry.driveId === "string" ? entry.driveId : "",
      error: typeof entry.error === "string" ? entry.error.slice(0, 300) : "",
      at: typeof entry.at === "string" ? entry.at : "",
    };
  }
  return state;
}

export function importProgress(state, items) {
  const total = items.length;
  const done = items.filter((item) => state.items[item.key]?.status === "done").length;
  const failed = items.filter((item) => state.items[item.key]?.status === "failed").length;
  return { total, done, failed, pending: total - done - failed, complete: total > 0 && done === total };
}

// All pending/failed uploads, in manifest order (failed items are retried).
// One /importlearn run processes ALL of them, not a small batch.
// With reverify=true (a manifest change), an item whose stored driveId no
// longer matches the manifest is pending too — its Drive file was replaced
// in the Sheet, so the bot must re-upload it. Items whose driveId matches
// are skipped even under reverify.
export function learnPendingItems(state, items, reverify = false) {
  return items.filter((item) => {
    const entry = state.items[item.key];
    if (entry?.status !== "done") return true;
    return reverify && entry.driveId !== item.driveId;
  });
}

// Stable hash of the manifest content that decides the import: lesson ids,
// titles, and every item's driveId/url/text. The Worker stores it with the
// import state; when a deploy carries a different hash, the scheduled
// auto-import knows the Sheet changed (see maybeAutoImportLearn).
export function learnManifestHash(levels = LEARN_LEVELS) {
  const projection = levels.map((level) => ({
    id: level.id,
    title: level.title,
    lessons: (level.lessons ?? []).map((lesson) => ({
      id: lesson.id,
      title: lesson.title,
      items: (lesson.items ?? []).map((item) => ({
        key: item.key,
        kind: item.kind,
        driveId: item.driveId ?? "",
        url: item.url ?? "",
        text: item.text ?? "",
      })),
    })),
  }));
  const text = JSON.stringify(projection);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}


// ---------------------------------------------------------------------------
// Lesson lookup + send plan (one tap sends the whole lesson, in order)
// ---------------------------------------------------------------------------

export function findLearnLesson(lessonId, levels = LEARN_LEVELS) {
  const id = String(lessonId ?? "").trim();
  for (const level of levels) {
    const lesson = level.lessons.find((l) => l.id === id);
    if (lesson) return lesson;
  }
  return null;
}

// Ordered send steps for one tap on a lesson button, or null when the
// lesson is not found or not fully ready (a media item without a file_id).
// Steps carry everything the sender needs: media steps hold the stored
// Telegram file_id, text steps the exercise text, url steps the Forms link.
export function learnLessonSendPlan(lesson, state) {
  if (!lesson || !Array.isArray(lesson.items) || !lesson.items.length) return null;
  const steps = [];
  for (const item of lesson.items) {
    if (item.kind === "video" || item.kind === "photo") {
      const entry = state.items[learnItemKey(lesson.id, item.key)];
      if (entry?.status !== "done" || !entry.fileId) return null;
      steps.push({ kind: item.kind, fileId: entry.fileId, caption: lesson.title });
    } else if (item.kind === "text") {
      steps.push({ kind: "text", text: String(item.text ?? "") });
    } else if (item.kind === "url") {
      steps.push({ kind: "url", url: String(item.url ?? ""), label: cleanButtonLabel(item.label) });
    } else {
      return null;
    }
  }
  return steps.length ? steps : null;
}

// ---------------------------------------------------------------------------
// Menu building — only the two level menus, one button per ready lesson.
// A lesson button is never created without every item ready.
// ---------------------------------------------------------------------------

function isItemReady(state, lessonId, item) {
  if (item.kind === "text" || item.kind === "url") return true;
  const entry = state.items[learnItemKey(lessonId, item.key)];
  return entry?.status === "done" && Boolean(entry.fileId);
}

export function buildLearnMenus(levels = LEARN_LEVELS, state = emptyImportState()) {
  const menus = [];
  let lessonsBuilt = 0;
  let buttonsBuilt = 0;
  for (const level of levels) {
    const lessonButtons = [];
    for (const lesson of level.lessons) {
      // A lesson appears only once ALL its items are ready (no half-built
      // lessons for users); tapping its single button then sends it all.
      if (!lesson.items.every((item) => isItemReady(state, lesson.id, item))) continue;
      lessonButtons.push({
        id: learnLessonButtonId(lesson.id),
        label: cleanButtonLabel(lesson.title),
        kind: "lesson",
        lessonId: lesson.id,
      });
      lessonsBuilt += 1;
    }
    if (!lessonButtons.length) continue; // level appears only once it has lessons
    const isLevel2 = level.id === "m_learn_l2";
    // Level 1 only, at the very top of the menu (above every lesson
    // button): "الحصول على الرقم الكودي" starts the in-bot code flow
    // (name, then phone, then the macro returns the code — see
    // src/getcode.js). The registration instructions text is kept as the
    // fallback when the macro cannot be reached.
    if (!isLevel2) {
      lessonButtons.unshift({
        id: `b_${level.id}_getcode`,
        label: "الحصول على الرقم الكودي",
        kind: "command",
        command: "/getcode",
      });
    }
    // The final-exam button sits right after the last lesson button
    // (Level 1: «المراجعة النهائية الرابعة»; Level 2: «المراجعة
    // النهائية الثانية») and before the certificate button (2026-11-29).
    lessonButtons.push({
      id: `b_${level.id}_finalexam`,
      label: isLevel2 ? FINAL_EXAM_L2_BUTTON : FINAL_EXAM_L1_BUTTON,
      kind: "command",
      command: isLevel2 ? FINAL_EXAM_L2_COMMAND : FINAL_EXAM_L1_COMMAND,
    });
    // The certificate button sits ABOVE the two nav buttons (not last):
    // it asks for the student's code and fetches the level certificate
    // (see src/certificates.js). No level picker is needed — the level
    // is the menu.
    lessonButtons.push({
      id: `b_${level.id}_cert`,
      label: isLevel2 ? "الحصول على شهادة المستوى الثاني" : "الحصول على شهادة المستوى الأول",
      kind: "command",
      command: isLevel2 ? "/cert2" : "/cert1",
    });
    // Always with the user: a way back to dictionary search from inside
    // the level (leaves the menu and drops the reply keyboard, so the next
    // typed word searches instead of tapping a menu button).
    lessonButtons.push({
      id: `b_${level.id}_search`,
      label: "🔍 بحث في القاموس",
      kind: "command",
      command: "/search",
    });
    // A way back: the level menus have no parent, so the keyboard builder
    // adds no Back/Home row for them and the user would be stuck inside
    // the level (only /menu typed by hand would get them out). Both nav
    // buttons are the last two rows of every level menu, back first then
    // home — the same order as the native nav row. Both go to /menu: the
    // level menus have no parent, so back and home mean the same here.
    lessonButtons.push({
      id: `b_${level.id}_back`,
      label: "🔙 رجوع",
      kind: "command",
      command: "/menu",
    });
    lessonButtons.push({
      id: `b_${level.id}_home`,
      label: "🏠 الرئيسية",
      kind: "command",
      command: "/menu",
    });
    menus.push({
      id: level.id,
      title: cleanButtonLabel(level.title),
      text: level.title,
      parentId: null,
      buttons: lessonButtons,
    });
    buttonsBuilt += lessonButtons.length;
  }
  return { menus, counts: { levels: menus.length, lessons: lessonsBuilt, buttons: buttonsBuilt } };
}

// Menus the old importer built: one submenu per lesson (m_learn_l1_01 …
// m_learn_l2_10). The new design has no lesson submenus, so a rebuild must
// drop them; the level menus are replaced by the merge below. (The CI
// import's learn_root/learn_l1/learn_l2 menus have no "m_" prefix and are
// untouched by this.)
export const LEARN_LESSON_MENU_ID = /^m_learn_l[12]_\d{2}$/u;
export function dropStaleLearnLessonMenus(menus) {
  return (menus ?? []).filter((m) => !LEARN_LESSON_MENU_ID.test(String(m?.id ?? "").trim()));
}

// Merge incoming menus into the stored ones: menus with an incoming id are
// replaced, everything else (m_video, custom menus, the other import's
// learn_* menus) is preserved untouched. The result is normalized (and so
// capped at MAX_MENUS).
export function mergeMenus(existing, incoming) {
  const incomingIds = new Set(
    (incoming ?? []).map((m) => String(m?.id ?? "").trim()).filter(Boolean),
  );
  const kept = (existing?.menus ?? []).filter((m) => !incomingIds.has(String(m?.id ?? "").trim()));
  return normalizeMenus({ menus: [...kept, ...(incoming ?? [])] });
}

// ---------------------------------------------------------------------------
// Drive download + Telegram upload (Worker side; fetch is injectable in tests)
// ---------------------------------------------------------------------------

export function driveDownloadUrl(driveId) {
  return `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveId)}&export=download&confirm=t`;
}

export async function downloadDriveFile(driveId, fetchFn = globalThis.fetch, signal = undefined) {
  const response = await fetchFn(driveDownloadUrl(driveId), {
    redirect: "follow",
    // A 21MB file on a slow link needs more than a minute; a timeout
    // failure is retried from scratch, so a short timeout wastes the
    // whole download instead of letting it finish.
    signal: signal ? AbortSignal.any([AbortSignal.timeout(300000), signal]) : AbortSignal.timeout(300000),
  });
  const type = response.headers?.get?.("content-type") ?? "";
  if (!response.ok || type.includes("text/html")) {
    throw new Error(`Drive download failed for ${driveId}: HTTP ${response.status}`);
  }
  const data = await response.arrayBuffer();
  if (!data.byteLength) throw new Error(`Drive file is empty: ${driveId}`);
  if (data.byteLength > LEARN_MAX_UPLOAD_BYTES) {
    throw new Error(`Drive file over the 50MB Telegram cap: ${driveId}`);
  }
  return { data, type };
}

// Download one manifest item from Drive, upload it to Telegram in the admin
// chat, delete the sent message (the file_id stays valid), and return the
// captured file_id. Throws on any failure — the caller records it and moves on.
// `signal` aborts the in-flight transfers (see /importlearn cancel).
export async function uploadLearnFile(env, chatId, item, fetchFn = globalThis.fetch, signal = undefined) {
  const { data, type } = await downloadDriveFile(item.driveId, fetchFn, signal);
  const method = item.kind === "video" ? "sendVideo" : "sendPhoto";
  const field = item.kind === "video" ? "video" : "photo";
  const mime = /^(video|image)\//u.test(type) ? type : LEARN_DRIVE_MIME[item.kind];
  const filename = `${item.driveId}.${item.kind === "video" ? "mp4" : "jpg"}`;
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("caption", String(item.title).slice(0, 900));
  form.append(field, new Blob([data], { type: mime }), filename);
  const response = await fetchFn(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    body: form,
    signal: signal ? AbortSignal.any([AbortSignal.timeout(300000), signal]) : AbortSignal.timeout(300000),
  });
  const parsed = await response.json().catch(() => null);
  if (!response.ok || !parsed?.ok) {
    throw new Error(`Telegram ${method} failed: ${parsed?.description ?? response.status}`);
  }
  const media = item.kind === "video" ? parsed.result?.video : parsed.result?.photo?.at(-1);
  const fileId = media?.file_id;
  if (!fileId) throw new Error(`Telegram ${method} returned no file_id`);
  const messageId = parsed.result?.message_id;
  if (messageId) {
    // Best effort: keep the admin chat clean; the file_id stays valid.
    await fetchFn(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/deleteMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
  }
  return { fileId, fileUniqueId: media?.file_unique_id ?? "" };
}

// ---------------------------------------------------------------------------
// Fast import (2026-11-13): the old loop uploaded one file at a time — a
// Drive download plus a Telegram upload per file, 20-40s each, so 50 files
// took 20+ minutes, and 30 of them failed on the slow run (flood control /
// slow downloads, with no retry at all). The new loop uploads
// LEARN_IMPORT_CONCURRENCY files at once and retries transient failures.
// ---------------------------------------------------------------------------

export const LEARN_IMPORT_CONCURRENCY = 5;
export const LEARN_IMPORT_ATTEMPTS = 3;

// Telegram flood control names the wait in the error ("Too Many Requests:
// retry after 35"). Returns the seconds to wait (capped at 60), or null
// when the error carries no wait.
export function parseRetryAfter(error) {
  const text = error instanceof Error ? error.message : String(error ?? "");
  const match = /retry after (\d+)/i.exec(text);
  if (!match) return null;
  return Math.min(Math.max(parseInt(match[1], 10) || 0, 0), 60);
}

// Permanent failures are not worth retrying: a 404 means the Drive file
// is gone, a 400 means the request itself is bad, a file over the cap
// will never fit, an empty file will stay empty. Everything else (flood
// control, timeouts, 5xx, network errors) is transient and retried.
// Without this, a systematically failing file burned 3 attempts × up to
// 120s each and held its whole batch hostage.
const PERMANENT_IMPORT_ERRORS = [/HTTP 404\b/, /Bad Request/i, /file is too big/i, /over the .* cap/i, /is empty/i];
export function isRetryableImportError(error) {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return !PERMANENT_IMPORT_ERRORS.some((re) => re.test(text));
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The error a cancelled upload fails with: the pool aborts the item's
// controller with this error, and the retry loop must NOT retry it.
export const IMPORT_CANCELLED_MESSAGE = "import cancelled";
export function isImportCancelledError(error) {
  if (!error || typeof error !== "object") return false;
  return error.message === IMPORT_CANCELLED_MESSAGE || error.name === "AbortError";
}

// Sleep unless the signal aborts first (a retry backoff must not make a
// cancelled run wait out a 60s flood-control delay).
function sleepOrAbort(ms, signal, sleepFn) {
  if (!signal) return sleepFn(ms);
  if (signal.aborted) throw signal.reason ?? new Error(IMPORT_CANCELLED_MESSAGE);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error(IMPORT_CANCELLED_MESSAGE));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

// Upload one item, retrying transient failures: a flood-control wait is
// honoured exactly; anything else waits 2s, then 5s. Permanent failures
// fail after the first attempt, and a cancelled upload is never retried.
export async function uploadWithRetry(item, uploadFn, { attempts = LEARN_IMPORT_ATTEMPTS, sleepFn = sleep, signal = undefined } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await uploadFn(item);
    } catch (error) {
      lastError = error;
      if (attempt === attempts || isImportCancelledError(error) || !isRetryableImportError(error)) break;
      const retryAfter = parseRetryAfter(error);
      await sleepOrAbort(retryAfter != null ? retryAfter * 1000 : attempt === 1 ? 2000 : 5000, signal, sleepFn);
    }
  }
  throw lastError;
}

// Upload items with a rolling pool of `concurrency` workers: whenever a
// worker finishes an item it picks the next one, so one slow file holds a
// single slot instead of a whole batch (the old fixed batches stalled
// everything behind one hanging download). onSettled(item, result) runs
// for every item as it settles (result is { ok: true, uploaded },
// { ok: false, error } or { ok: false, error, cancelled: true } — a
// cancelled item is NOT counted as failed and keeps its previous status,
// so the next run retries it). isCancelled, when given, is polled every
// `cancelPollMs` by one shared timer: when it says yes, every in-flight
// upload is aborted at once, so a cancel lands in seconds instead of
// waiting out the slowest file. Item failures never throw here — they
// are reported through onSettled, and a throwing onSettled cannot abort
// the pool. Returns { done, failed } (cancelled items count as neither).
export async function runImportUploads(items, uploadFn, onSettled, { concurrency = LEARN_IMPORT_CONCURRENCY, attempts = LEARN_IMPORT_ATTEMPTS, sleepFn = sleep, isCancelled = null, cancelPollMs = 2000 } = {}) {
  let done = 0;
  let failed = 0;
  let next = 0;
  const controllers = new Set();
  let poller = null;
  if (isCancelled) {
    poller = setInterval(() => {
      isCancelled().then((yes) => {
        if (yes) for (const controller of controllers) controller.abort(new Error(IMPORT_CANCELLED_MESSAGE));
      }).catch(() => {});
    }, cancelPollMs);
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      if (isCancelled && (await isCancelled())) return;
      const index = next;
      next += 1;
      if (index >= items.length) return;
      const item = items[index];
      const controller = new AbortController();
      controllers.add(controller);
      let result;
      try {
        const uploaded = await uploadWithRetry(item, (it) => uploadFn(it, controller.signal), { attempts, sleepFn, signal: controller.signal });
        done += 1;
        result = { ok: true, uploaded };
      } catch (error) {
        if (isImportCancelledError(error)) {
          result = { ok: false, error, cancelled: true };
        } else {
          failed += 1;
          result = { ok: false, error };
        }
      } finally {
        controllers.delete(controller);
      }
      try {
        await onSettled(item, result);
      } catch (error) {
        console.error("Learn import onSettled failed", error instanceof Error ? error.message : "unknown error");
      }
    }
  });
  try {
    await Promise.all(workers);
  } finally {
    if (poller) clearInterval(poller);
  }
  return { done, failed };
}

// ---------------------------------------------------------------------------
// Command parsing + progress text
// ---------------------------------------------------------------------------

export function parseImportLearnArg(text) {
  const arg = String(text ?? "").slice("/importlearn".length).trim().toLowerCase();
  if (!arg) return "run";
  if (arg === "status") return "status";
  if (arg === "reset") return "reset";
  if (arg === "cancel") return "cancel";
  return "usage";
}

export function learnImportStartText(progress) {
  const remaining = progress.total - progress.done;
  return `⏳ <b>جارٍ استيراد كل الدروس...</b>\n\nمتبقٍ ${remaining} ملف من ${progress.total} — سأرسل لك رسالة عند الانتهاء.`;
}

export function learnProgressText(progress, errors = []) {
  const lines = [
    `📥 <b>استيراد دروس القبطي</b>\n\nتم: <b>${progress.done}/${progress.total}</b> ملف (متبقٍ ${progress.pending}${progress.failed ? `، فشل ${progress.failed}` : ""}).`,
  ];
  if (progress.complete) {
    lines.push("✅ اكتمل الاستيراد — كل الدروس متاحة الآن من /menu (المستوى الأول / المستوى الثاني).");
  } else {
    lines.push("لإعادة محاولة العناصر الفاشلة شغّل /importlearn مرة أخرى (يعيد المحاولة من حيث توقف، ولا يعيد رفع ما تم). وللحالة: /importlearn status — وللبدء من جديد: /importlearn reset.");
  }
  for (const error of errors.slice(0, 5)) lines.push(`⚠️ ${error}`);
  if (errors.length > 5) lines.push(`… و${errors.length - 5} أخطاء أخرى.`);
  return lines.join("\n");
}
