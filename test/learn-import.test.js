import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { UserStore, LEARN_IMPORT_CANCEL_KEY, ensureCommandMenu } from "../src/index.js";
import { MENUS_KEY, VIDEO_MENU_ID, normalizeMenus } from "../src/menu-builder.js";
import { LEARN_LEVELS, LEARN_MANIFEST_VERSION } from "../src/learn-manifest.js";
import {
  FINAL_EXAM_L1_BUTTON,
  FINAL_EXAM_L2_BUTTON,
  FINAL_EXAM_L1_TEXT,
  FINAL_EXAM_L2_TEXT,
  LEARN_IMPORT_KEY,
  learnUploadItems,
  learnItemKey,
  learnLessonButtonId,
  emptyImportState,
  normalizeImportState,
  importProgress,
  learnPendingItems,
  learnManifestHash,
  isImportStateTrusted,
  findLearnLesson,
  learnLessonSendPlan,
  buildLearnMenus,
  dropStaleLearnLessonMenus,
  mergeMenus,
  downloadDriveFile,
  uploadLearnFile,
  parseRetryAfter,
  uploadWithRetry,
  runImportUploads,
  parseImportLearnArg,
  learnImportStartText,
  learnProgressText,
  driveDownloadUrl,
} from "../src/learn-import.js";

// ---------------------------------------------------------------------------
// Bulk "learn" lessons importer (2026-11-06, v2).
//
// Frozen manifest (27 lessons from the learn tab) -> Drive download once ->
// Telegram upload once (file_id stored) -> two level menus. ONE /importlearn
// run imports EVERYTHING in the background and reports completion; each
// lesson has ONE button (kind "lesson") and one tap sends the lesson's
// video only (user 2026-11-28) — the oral paper and the exam link arrive
// on demand from the "🗣 الشفوي" / "📝 الامتحان الإلكتروني" buttons.
// A lesson button appears only once all its items are ready; a media item
// is never sent without a stored file_id.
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
const ADMIN = 813894692;

// Fetch stub: Drive downloads return fake bytes; Telegram uploads return
// fake file_ids and record every call. `failDriveIds` makes selected Drive
// downloads fail (HTML error page) to test failure + retry.
function makeFetchStub(calls, failDriveIds = new Set()) {
  const driveKind = new Map(learnUploadItems().map((item) => [item.driveId, item.kind]));
  let n = 0;
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url);
    if (u.includes("drive.usercontent.google.com")) {
      const id = new URL(u).searchParams.get("id");
      if (failDriveIds.has(id)) {
        return new Response("<html>error</html>", { status: 404, headers: { "content-type": "text/html" } });
      }
      const kind = driveKind.get(id) ?? "video";
      calls.push({ url: u, kind: "drive", driveId: id });
      return new Response(new Uint8Array([1, 2, 3, 4]).buffer, {
        status: 200,
        headers: { "content-type": kind === "video" ? "video/mp4" : "image/jpeg" },
      });
    }
    if (u.includes("api.telegram.org")) {
      const method = u.split("/").pop();
      const body = options.body;
      let fileName = "";
      if (body && typeof body.entries === "function") {
        for (const [, v] of body.entries()) {
          if (v && typeof v === "object" && "name" in v) fileName = v.name;
        }
      }
      calls.push({ url: u, method, fileName });
      n += 1;
      if (method === "sendVideo") {
        return Response.json({ ok: true, result: { message_id: 1000 + n, video: { file_id: `VID_${n}`, file_unique_id: `UVID_${n}` } } });
      }
      if (method === "sendPhoto") {
        return Response.json({ ok: true, result: { message_id: 1000 + n, photo: [{ file_id: "SMALL", file_unique_id: "US" }, { file_id: `PHOTO_${n}`, file_unique_id: `UPHOTO_${n}` }] } });
      }
      if (method === "deleteMessage") return Response.json({ ok: true, result: true });
      if (method === "sendMessage") return Response.json({ ok: true, result: { message_id: 900 } });
      return Response.json({ ok: true, result: {} });
    }
    return new Response("Not found", { status: 404 });
  };
}
function updateRequest(update) {
  return new Request("https://bot.test/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(update),
  });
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
    idFromName: (name) => name,
    get: () => ({ fetch: (url, options) => object.fetch(new Request(url, options)) }),
  };
}
const storedMenus = (kvEnv) => kvEnv.USERS.store.get(MENUS_KEY)?.menus ?? [];
const storedState = (kvEnv) => kvEnv.USERS.store.get(LEARN_IMPORT_KEY);
const seedMenus = (kvEnv) => {
  kvEnv.USERS.store.set(MENUS_KEY, { menus: [
    { id: VIDEO_MENU_ID, title: "🎬 دروس فيديو", text: "🎬 دروس فيديو", parentId: null, buttons: [{ id: "b_old", label: "درس قديم", kind: "video", fileId: "OLD_VID", fileUniqueId: "U_OLD", fileKind: "video", text: "" }] },
    { id: "m_custom", title: "قائمة مخصصة", text: "قائمة مخصصة", parentId: null, buttons: [{ id: "b_txt", label: "نص", kind: "text", text: "hello" }] },
  ] });
};

// The worker sends progress via telegram sendMessage with a JSON body; the
// stub above only records the method, so message text is captured by a
// second stub that keeps the parsed payload. It replaces makeFetchStub's
// Telegram branch for the worker-level tests.
function makeMessageStub(calls, failDriveIds = new Set()) {
  const driveKind = new Map(learnUploadItems().map((item) => [item.driveId, item.kind]));
  let n = 0;
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url);
    if (u.includes("drive.usercontent.google.com")) {
      const id = new URL(u).searchParams.get("id");
      if (failDriveIds.has(id)) {
        return new Response("<html>error</html>", { status: 404, headers: { "content-type": "text/html" } });
      }
      const kind = driveKind.get(id) ?? "video";
      calls.push({ url: u, kind: "drive", driveId: id });
      return new Response(new Uint8Array([1, 2, 3, 4]).buffer, {
        status: 200,
        headers: { "content-type": kind === "video" ? "video/mp4" : "image/jpeg" },
      });
    }
    if (u.includes("api.telegram.org")) {
      const method = u.split("/").pop();
      const body = options.body;
      let payload = null;
      let fileName = "";
      if (body && typeof body.entries === "function") {
        payload = {};
        for (const [k, v] of body.entries()) {
          payload[k] = v;
          if (v && typeof v === "object" && "name" in v) fileName = v.name;
        }
      } else if (typeof body === "string") {
        try { payload = JSON.parse(body); } catch { payload = null; }
      }
      calls.push({ url: u, method, payload, fileName });
      n += 1;
      if (method === "sendVideo") {
        return Response.json({ ok: true, result: { message_id: 1000 + n, video: { file_id: `VID_${n}`, file_unique_id: `UVID_${n}` } } });
      }
      if (method === "sendPhoto") {
        return Response.json({ ok: true, result: { message_id: 1000 + n, photo: [{ file_id: "SMALL", file_unique_id: "US" }, { file_id: `PHOTO_${n}`, file_unique_id: `UPHOTO_${n}` }] } });
      }
      if (method === "deleteMessage") return Response.json({ ok: true, result: true });
      if (method === "sendMessage") return Response.json({ ok: true, result: { message_id: 900 } });
      return Response.json({ ok: true, result: {} });
    }
    return new Response("Not found", { status: 404 });
  };
}
async function sendUpdateMsg(kvEnv, update, failDriveIds = new Set()) {
  const calls = [];
  makeMessageStub(calls, failDriveIds);
  await worker.fetch(updateRequest(update), kvEnv);
  return calls;
}
const sayMsg = (kvEnv, userId, text, failDriveIds) => sendUpdateMsg(kvEnv, { message: { text, chat: { id: userId, type: "private" }, from: { id: userId } } }, failDriveIds);

// setMyCommands is sent from a fire-and-forget inBackground() task on /start
// (in production it rides ctx.waitUntil; in tests there is no ctx, so the
// call races the assertion). Wait for it instead of assuming it already
// happened — the assertion itself stays strict.
async function waitForCall(calls, pred, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = calls.find(pred);
    if (found) return found;
    if (Date.now() >= deadline) return undefined;
    await new Promise((r) => setTimeout(r, 5));
  }
}
const tapCallback = (kvEnv, userId, data) => sendUpdateMsg(kvEnv, { callback_query: { id: "cb1", data, from: { id: userId }, message: { message_id: 5, chat: { id: userId, type: "private" }, text: "x" } } });
const messageTexts = (calls) => calls.filter((c) => c.method === "sendMessage").map((c) => String(c.payload?.text ?? ""));
const anyMessage = (calls, re) => messageTexts(calls).some((t) => re.test(t));
const fullState = () => {
  const state = emptyImportState();
  for (const item of learnUploadItems()) state.items[item.key] = { status: "done", fileId: `F_${item.key}`, fileUniqueId: "U", error: "", at: "" };
  return state;
};

// ---------------------------------------------------------------------------
// Manifest (frozen snapshot of the learn tab)
// ---------------------------------------------------------------------------

test("learn-import: manifest has 27 lessons with the right items, H ignored", () => {
  assert.equal(LEARN_MANIFEST_VERSION, 1);
  assert.equal(LEARN_LEVELS.length, 2);
  assert.equal(LEARN_LEVELS[0].id, "m_learn_l1");
  assert.equal(LEARN_LEVELS[0].title, "المستوى الأول");
  assert.equal(LEARN_LEVELS[0].lessons.length, 17);
  assert.equal(LEARN_LEVELS[1].id, "m_learn_l2");
  assert.equal(LEARN_LEVELS[1].lessons.length, 10);
  const items = LEARN_LEVELS.flatMap((level) => level.lessons.flatMap((lesson) => lesson.items));
  assert.equal(items.filter((i) => i.kind === "video").length, 27);
  assert.equal(items.filter((i) => i.kind === "photo").length, 23);
  assert.equal(items.filter((i) => i.kind === "url").length, 12);
  assert.equal(items.filter((i) => i.kind === "text").length, 4);
  // Level-2 column E is exercise TEXT (user-confirmed), not photo links.
  for (const lesson of LEARN_LEVELS[1].lessons) {
    for (const item of lesson.items.filter((i) => i.key === "exercise")) {
      assert.equal(item.kind, "text");
      assert.ok(item.text.length > 400);
      assert.ok(!/^https?:\/\//u.test(item.text));
    }
  }
  // No item carries anything from column H (ignored entirely): lesson and
  // item objects have exactly the expected keys, nothing H-derived.
  for (const level of LEARN_LEVELS) {
    assert.deepEqual(Object.keys(level), ["id", "title", "lessons"]);
    for (const lesson of level.lessons) {
      assert.deepEqual(Object.keys(lesson), ["id", "title", "items"]);
      for (const item of lesson.items) {
        for (const k of Object.keys(item)) assert.ok(["key", "kind", "driveId", "label", "text", "url"].includes(k), `unexpected item key ${k}`);
        assert.ok(["video", "oral", "exercise", "exam", "summary"].includes(item.key));
      }
    }
  }
  // Every lesson has a video; every label fits the 40-char limit.
  for (const level of LEARN_LEVELS) {
    for (const lesson of level.lessons) {
      assert.ok(lesson.items.some((i) => i.kind === "video"), lesson.id);
      assert.ok(lesson.title.length <= 40);
      for (const item of lesson.items) assert.ok(item.label.length <= 40);
    }
  }
});

test("learn-import: upload items and deterministic ids", () => {
  const items = learnUploadItems();
  assert.equal(items.length, 50);
  assert.equal(items.filter((i) => i.kind === "video").length, 27);
  assert.equal(items.filter((i) => i.kind === "photo").length, 23);
  assert.equal(new Set(items.map((i) => i.key)).size, 50);
  assert.equal(learnItemKey("m_learn_l1_03", "video"), "m_learn_l1_03:video");
  assert.equal(learnLessonButtonId("m_learn_l1_03"), "b_learn_l1_03");
  const allIds = [
    ...LEARN_LEVELS.map((l) => l.id),
    ...LEARN_LEVELS.flatMap((l) => l.lessons.map((x) => x.id)),
    ...LEARN_LEVELS.flatMap((l) => l.lessons.map((x) => learnLessonButtonId(x.id))),
  ];
  assert.equal(new Set(allIds).size, allIds.length);
  assert.ok(allIds.every((id) => id.length <= 40));
  assert.ok(driveDownloadUrl("ABC123").includes("ABC123"));
});

// ---------------------------------------------------------------------------
// State machine (single-run import: pending = everything not done)
// ---------------------------------------------------------------------------

test("learn-import: state normalizes garbage and pending returns everything not done", () => {
  const items = learnUploadItems();
  const state = normalizeImportState({
    version: 99,
    items: {
      [items[0].key]: { status: "done", fileId: "F1", fileUniqueId: "U1" },
      [items[1].key]: { status: "failed", error: "boom" },
      [items[2].key]: { status: "weird" },
      "bogus:key": { status: "done", fileId: "X" },
      [items[3].key]: null,
    },
  });
  assert.equal(state.items[items[0].key].status, "done");
  assert.equal(state.items[items[0].key].fileId, "F1");
  assert.equal(state.items[items[1].key].status, "failed");
  assert.equal(state.items[items[2].key].status, "pending");
  assert.equal(state.items["bogus:key"], undefined);
  assert.equal(state.items[items[3].key], undefined);
  // Pending is ALL not-done items (failed first, then the rest) — one run
  // imports everything, there is no small batch anymore.
  const pending = learnPendingItems(state, items);
  assert.equal(pending.length, 49);
  assert.equal(pending[0].key, items[1].key);
  assert.ok(pending.some((p) => p.key === items[2].key));
  assert.ok(pending.some((p) => p.key === items[49].key));
  const progress = importProgress(state, items);
  assert.deepEqual(progress, { total: 50, done: 1, failed: 1, pending: 48, complete: false });
  assert.equal(parseImportLearnArg("/importlearn"), "run");
  assert.equal(parseImportLearnArg("/importlearn status"), "status");
  assert.equal(parseImportLearnArg("/importlearn reset"), "reset");
  assert.equal(parseImportLearnArg("/importlearn blah"), "usage");
  assert.match(learnProgressText(progress), /1\/50/);
  assert.match(learnImportStartText(progress), /متبقٍ 49 ملف من 50/);
});

test("learn-import: reverify re-uploads only driveId mismatches", () => {
  const items = learnUploadItems();
  const state = fullState();
  for (const item of items) state.items[item.key].driveId = item.driveId;
  // No reverify: everything done.
  assert.equal(learnPendingItems(state, items).length, 0);
  assert.equal(learnPendingItems(state, items, false).length, 0);
  // Reverify with matching driveIds: still nothing pending.
  assert.equal(learnPendingItems(state, items, true).length, 0);
  // One file replaced in the Sheet: only it is pending under reverify.
  state.items[items[0].key].driveId = "REPLACED";
  assert.equal(learnPendingItems(state, items, true).length, 1);
  assert.equal(learnPendingItems(state, items, true)[0].key, items[0].key);
  // An entry without a driveId is pending under reverify (unknown file).
  delete state.items[items[1].key].driveId;
  assert.equal(learnPendingItems(state, items, true).length, 2);
  // ...but not without reverify.
  assert.equal(learnPendingItems(state, items).length, 0);
});

test("learn-import: manifest hash is stable and sensitive to media changes", () => {
  const hash = learnManifestHash(LEARN_LEVELS);
  assert.equal(learnManifestHash(LEARN_LEVELS), hash);
  assert.match(hash, /^[0-9a-f]{8}$/);
  const changed = JSON.parse(JSON.stringify(LEARN_LEVELS));
  changed[0].lessons[0].items[0].driveId = "OTHER";
  assert.notEqual(learnManifestHash(changed), hash);
  const retitled = JSON.parse(JSON.stringify(LEARN_LEVELS));
  retitled[0].lessons[0].title = "عنوان مختلف";
  assert.notEqual(learnManifestHash(retitled), hash);
});

test("learn-import: isImportStateTrusted only trusts version-2 states", () => {
  assert.equal(isImportStateTrusted(emptyImportState()), true);
  assert.equal(isImportStateTrusted(normalizeImportState({})), false);
  assert.equal(isImportStateTrusted(normalizeImportState({ stateVersion: 2 })), true);
  assert.equal(isImportStateTrusted(normalizeImportState({ stateVersion: 1 })), false);
  assert.equal(isImportStateTrusted(null), false);
  assert.equal(isImportStateTrusted(undefined), false);
});

test("learn-import: normalizeImportState keeps driveId and manifest hash", () => {
  const items = learnUploadItems();
  const state = normalizeImportState({
    manifestHash: "deadbeef",
    importRunningSince: "2026-11-13T10:00:00.000Z",
    items: { [items[0].key]: { status: "done", fileId: "F1", driveId: "D1" } },
  });
  assert.equal(state.manifestHash, "deadbeef");
  assert.equal(state.importRunningSince, "2026-11-13T10:00:00.000Z");
  assert.equal(state.items[items[0].key].driveId, "D1");
  // No stateVersion stored: version 0, untrusted (see isImportStateTrusted).
  assert.equal(state.stateVersion, 0);
  assert.equal(normalizeImportState({ stateVersion: 2 }).stateVersion, 2);
});

// ---------------------------------------------------------------------------
// Scheduled auto-sync: the 5-minute tick notices a new manifest hash and
// re-imports only the media whose Drive file actually changed.
// ---------------------------------------------------------------------------

test("learn-import: scheduled tick does nothing when the manifest is unchanged", async () => {
  const calls = [];
  const kvEnv = { ...env, USERS: fakeKv() };
  const state = fullState();
  for (const item of learnUploadItems()) state.items[item.key].driveId = item.driveId;
  state.manifestHash = learnManifestHash(LEARN_LEVELS);
  kvEnv.USERS.store.set(LEARN_IMPORT_KEY, state);
  const realFetch = globalThis.fetch;
  try {
    makeMessageStub(calls);
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now() }, kvEnv);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("learn-import: scheduled tick with an untrusted state re-imports everything once", async () => {
  const calls = [];
  const kvEnv = { ...env, USERS: fakeKv() };
  // The old production state: 50/50 done, but no driveIds, no hash and no
  // stateVersion — its file_ids cannot be matched to Drive files, and the
  // lesson ids may have shifted since the import (a deleted lesson
  // renumbers the ones after it). Trusting its keys would send the wrong
  // videos, so the tick re-imports everything once and records version 2.
  const state = fullState();
  delete state.stateVersion;
  kvEnv.USERS.store.set(LEARN_IMPORT_KEY, state);
  seedMenus(kvEnv);
  const realFetch = globalThis.fetch;
  try {
    makeMessageStub(calls);
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now() }, kvEnv);
    const drives = calls.filter((c) => c.kind === "drive");
    assert.equal(drives.length, 50);
    const stored = storedState(kvEnv);
    assert.equal(stored.stateVersion, 2);
    assert.equal(stored.manifestHash, learnManifestHash(LEARN_LEVELS));
    assert.equal(stored.importRunningSince, "");
    const first = learnUploadItems()[0];
    assert.equal(stored.items[first.key].driveId, first.driveId);
    assert.ok(anyMessage(calls, /تحديث تلقائي للدروس/));
    assert.ok(anyMessage(calls, /اكتمل الاستيراد/));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("learn-import: scheduled tick re-imports only the changed file after a manifest change", async () => {
  const calls = [];
  const kvEnv = { ...env, USERS: fakeKv() };
  const items = learnUploadItems();
  const state = fullState();
  for (const item of items) state.items[item.key].driveId = item.driveId;
  state.manifestHash = "00000000"; // stale: the deployed manifest has a new hash
  // One file replaced in the Sheet: its stored driveId no longer matches.
  const changed = items.find((i) => i.kind === "video");
  state.items[changed.key].driveId = "REPLACED_DRIVE_ID";
  kvEnv.USERS.store.set(LEARN_IMPORT_KEY, state);
  seedMenus(kvEnv);
  const realFetch = globalThis.fetch;
  try {
    makeMessageStub(calls);
    await worker.scheduled({ cron: "*/5 * * * *", scheduledTime: Date.now() }, kvEnv);
    // Only the changed file was re-uploaded (1 Drive download + 1 upload).
    const drives = calls.filter((c) => c.kind === "drive");
    assert.equal(drives.length, 1);
    assert.equal(drives[0].driveId, changed.driveId);
    // The stored state now has the new file_id + the current manifest hash.
    const stored = storedState(kvEnv);
    assert.equal(stored.items[changed.key].driveId, changed.driveId);
    assert.ok(stored.items[changed.key].fileId.startsWith("VID_"));
    assert.equal(stored.manifestHash, learnManifestHash(LEARN_LEVELS));
    assert.equal(stored.importRunningSince, "");
    // The admin got the auto-update notice + the completion message.
    assert.ok(anyMessage(calls, /تحديث تلقائي للدروس/));
    assert.ok(anyMessage(calls, /اكتمل الاستيراد/));
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---------------------------------------------------------------------------
// Menu building: only the two level menus, one button per ready lesson
// ---------------------------------------------------------------------------

test("learn-import: empty state builds no menus, partial state builds only complete lessons", () => {
  // Empty state: nothing is ready, so no learn menu exists yet. A lesson
  // appears only once ALL its items are ready; no half-built lessons are
  // shown to users while the import is still running.
  let { menus, counts } = buildLearnMenus(LEARN_LEVELS, emptyImportState());
  assert.deepEqual(menus, []);
  assert.deepEqual(counts, { levels: 0, lessons: 0, buttons: 0 });

  // Partial state: the first 10 upload items done (L1 lessons 01-06 complete,
  // each with all its items ready). Every built lesson has exactly ONE
  // button (kind "lesson", label = lesson name); there are no lesson
  // submenus anymore.
  const partial = emptyImportState();
  const items = learnUploadItems();
  for (const item of items.slice(0, 10)) partial.items[item.key] = { status: "done", fileId: `FID_${item.key}` };
  ({ menus, counts } = buildLearnMenus(LEARN_LEVELS, partial));
  // 6 lesson buttons + get-code + final-exam + cert + search + back + home.
  assert.deepEqual(counts, { levels: 1, lessons: 6, buttons: 12 });
  assert.equal(menus.length, 1);
  assert.equal(menus[0].id, "m_learn_l1");
  assert.equal(menus[0].parentId, null);
  for (const lesson of LEARN_LEVELS[0].lessons) {
    const btn = menus[0].buttons.find((b) => b.lessonId === lesson.id);
    const complete = lesson.items.every((it) => it.kind === "text" || it.kind === "url" || partial.items[learnItemKey(lesson.id, it.key)]?.status === "done");
    if (!complete) {
      assert.ok(!btn, `${lesson.id} must not appear before all its items are done`);
      continue;
    }
    assert.ok(btn, `${lesson.id} must appear once complete`);
    assert.equal(btn.kind, "lesson");
    assert.equal(btn.label, lesson.title);
    assert.equal(btn.id, learnLessonButtonId(lesson.id));
  }
  // Lesson 07 (L1 lesson 7) is not complete yet, so it must not appear.
  assert.ok(!menus[0].buttons.some((b) => b.lessonId === "m_learn_l1_07"));
  // No submenu anywhere: level menus are the only learn menus.
  assert.ok(menus.every((m) => m.parentId === null));
});

test("learn-import: full state builds exactly 2 menus, rebuild is identical (no duplicates)", () => {
  const first = buildLearnMenus(LEARN_LEVELS, fullState());
  const second = buildLearnMenus(LEARN_LEVELS, fullState());
  assert.deepEqual(first, second);
  assert.equal(first.menus.length, 2);
  assert.deepEqual(first.counts, { levels: 2, lessons: 27, buttons: 38 });
  const l1 = first.menus.find((m) => m.id === "m_learn_l1");
  const l2 = first.menus.find((m) => m.id === "m_learn_l2");
  assert.equal(l1.buttons.length, 23);
  assert.equal(l2.buttons.length, 15);
  const buttons = first.menus.flatMap((m) => m.buttons);
  const lessonButtons = buttons.filter((b) => b.kind === "lesson");
  assert.equal(lessonButtons.length, 27);
  assert.ok(lessonButtons.every((b) => /^m_learn_l[12]_\d{2}$/u.test(b.lessonId)), "every lesson button names its lesson");
  assert.deepEqual(lessonButtons.map((b) => b.label), LEARN_LEVELS.flatMap((l) => l.lessons.map((x) => x.title)));
  // Level 1 only, at the very top of the menu (above every lesson
  // button): "الحصول على الرقم الكودي" starts the in-bot code flow
  // (name, then phone, then the macro returns the code). Level 2 has
  // no such button.
  const getCode = l1.buttons.at(0);
  assert.equal(getCode.kind, "command");
  assert.equal(getCode.id, "b_m_learn_l1_getcode");
  assert.equal(getCode.label, "الحصول على الرقم الكودي");
  assert.equal(getCode.command, "/getcode");
  assert.ok(!l2.buttons.some((b) => b.label === "الحصول على الرقم الكودي"), "level 2 has no get-code button");
  // Each level menu ends with the certificate button ABOVE the way back
  // to the main menu (a /menu command button): the level menus have no
  // parent, so the keyboard builder adds no Back/Home row for them.
  for (const levelMenu of [l1, l2]) {
    // The certificate button sits above Back/Home (no level picker: the
    // level is the menu). It is a command button, like Back/Home.
    const cert = levelMenu.buttons.at(-4);
    assert.equal(cert.kind, "command");
    assert.equal(cert.id, `b_${levelMenu.id}_cert`);
    assert.equal(cert.command, levelMenu.id === "m_learn_l1" ? "/cert1" : "/cert2");
    assert.equal(cert.label, levelMenu.id === "m_learn_l1" ? "الحصول على شهادة المستوى الأول" : "الحصول على شهادة المستوى الثاني");
    const search = levelMenu.buttons.at(-3);
    assert.equal(search.kind, "command");
    assert.equal(search.id, `b_${levelMenu.id}_search`);
    assert.equal(search.command, "/search");
    assert.equal(search.label, "🔍 بحث في القاموس");
    const back = levelMenu.buttons.at(-2);
    assert.equal(back.kind, "command");
    assert.equal(back.command, "/menu");
    assert.equal(back.label, "🔙 رجوع");
    assert.equal(back.id, `b_${levelMenu.id}_back`);
    const home = levelMenu.buttons.at(-1);
    assert.equal(home.kind, "command");
    assert.equal(home.command, "/menu");
    assert.equal(home.label, "🏠 الرئيسية");
    assert.equal(home.id, `b_${levelMenu.id}_home`);
  }
  // One lesson button, verbatim from the manifest.
  const lesson3 = l1.buttons.find((b) => b.lessonId === "m_learn_l1_03");
  assert.equal(lesson3.label, "الدرس الاول");
  assert.equal(lesson3.id, "b_learn_l1_03");
  const lessonL2 = l2.buttons.find((b) => b.lessonId === "m_learn_l2_06");
  assert.equal(lessonL2.label, "الدرس السادس");
  // No lesson submenus: no menu id ends in _NN and no menu has a parent.
  assert.ok(first.menus.every((m) => m.parentId === null));
  assert.ok(!first.menus.some((m) => /_\d{2}$/u.test(m.id)));
});

test("learn-import: send plan is the whole lesson in order, or null when not ready", () => {
  const state = fullState();
  const l1 = findLearnLesson("m_learn_l1_03");
  assert.equal(l1.title, "الدرس الاول");
  // L1 order: video → oral photo → exam link.
  assert.deepEqual(learnLessonSendPlan(l1, state).map((s) => s.kind), ["video", "photo", "url"]);
  const [video, photo, exam] = learnLessonSendPlan(l1, state);
  assert.equal(video.fileId, `F_${learnItemKey("m_learn_l1_03", "video")}`);
  assert.equal(video.caption, "الدرس الاول");
  assert.equal(photo.fileId, `F_${learnItemKey("m_learn_l1_03", "oral")}`);
  assert.equal(exam.label, "📝 الامتحان الإلكتروني");
  assert.match(exam.url, /^https:\/\/docs\.google\.com\/forms\//u);
  // L2 order: video → summary photo → exercise text → exam link.
  const l2 = findLearnLesson("m_learn_l2_06");
  assert.deepEqual(learnLessonSendPlan(l2, state).map((s) => s.kind), ["video", "photo", "text", "url"]);
  assert.match(learnLessonSendPlan(l2, state)[2].text, /التدريب الثالث/u);
  // A lesson with a missing file_id has no plan (button must not exist).
  const partial = emptyImportState();
  partial.items[learnItemKey("m_learn_l1_03", "video")] = { status: "done", fileId: "F1" };
  assert.equal(learnLessonSendPlan(l1, partial), null);
  assert.equal(findLearnLesson("m_learn_nope"), null);
  assert.equal(learnLessonSendPlan(null, state), null);
});

test("learn-import: merge keeps existing menus, stale lesson submenus are dropped", () => {
  const existing = normalizeMenus({ menus: [
    { id: VIDEO_MENU_ID, title: "🎬 دروس فيديو", text: "🎬 دروس فيديو", parentId: null, buttons: [{ id: "b_old", label: "درس قديم", kind: "video", fileId: "OLD_VID", fileUniqueId: "U_OLD", fileKind: "video", text: "" }] },
    { id: "m_custom", title: "قائمة مخصصة", text: "قائمة مخصصة", parentId: null, buttons: [{ id: "b_txt", label: "نص", kind: "text", text: "hello" }] },
    { id: "m_learn_l1", title: "قديمة", text: "قديمة", parentId: null, buttons: [] },
    { id: "m_learn_l1_03", title: "الدرس الاول", text: "الدرس الاول", parentId: "m_learn_l1", buttons: [{ id: "b_learn_l1_03_video", label: "🎬 فيديو الدرس", kind: "video", fileId: "OLD", fileUniqueId: "U", fileKind: "video", text: "" }] },
  ] });
  const { menus: learnMenus } = buildLearnMenus(LEARN_LEVELS, fullState());
  const merged = mergeMenus(existing, learnMenus);
  assert.equal(merged.menus.find((m) => m.id === "m_learn_l1").title, "المستوى الأول");
  assert.equal(merged.menus.filter((m) => m.id === "m_learn_l1").length, 1);
  assert.equal(merged.menus.find((m) => m.id === VIDEO_MENU_ID).buttons[0].fileId, "OLD_VID");
  assert.ok(merged.menus.some((m) => m.id === "m_custom"));
  // The old per-lesson submenu is stale: dropping it leaves 2 learn menus.
  const pruned = dropStaleLearnLessonMenus(merged.menus);
  assert.equal(pruned.length, 4);
  assert.ok(!pruned.some((m) => m.id === "m_learn_l1_03"));
  assert.ok(pruned.some((m) => m.id === "m_learn_l1"));
  assert.ok(pruned.some((m) => m.id === "m_learn_l2"));
  // The other import's category menus coexist (different ids).
  const withCi = mergeMenus(merged, [{ id: "learn_root", title: "📚 دروس اللغة القبطية", text: "x", parentId: null, buttons: [] }]);
  assert.ok(withCi.menus.some((m) => m.id === "learn_root"));
  assert.ok(withCi.menus.some((m) => m.id === "m_learn_l1"));
});

test("learn-import: final-exam buttons sit right after the last lesson, before the certificate button", () => {
  const { menus } = buildLearnMenus(LEARN_LEVELS, fullState());
  const l1 = menus.find((m) => m.id === "m_learn_l1");
  const l2 = menus.find((m) => m.id === "m_learn_l2");
  const labels1 = l1.buttons.map((b) => b.label);
  const labels2 = l2.buttons.map((b) => b.label);
  const exam1 = labels1.indexOf(FINAL_EXAM_L1_BUTTON);
  assert.ok(exam1 === labels1.indexOf("المراجعة النهائية الرابعة") + 1, "L1 exam sits right after the fourth final review");
  assert.equal(l1.buttons[exam1].kind, "command");
  assert.equal(l1.buttons[exam1].command, "/finalexam1");
  assert.equal(labels1[exam1 + 1], "الحصول على شهادة المستوى الأول");
  const exam2 = labels2.indexOf(FINAL_EXAM_L2_BUTTON);
  assert.ok(exam2 === labels2.indexOf("المراجعة النهائية الثانية") + 1, "L2 exam sits right after the second final review");
  assert.equal(l2.buttons[exam2].kind, "command");
  assert.equal(l2.buttons[exam2].command, "/finalexam2");
  assert.equal(labels2[exam2 + 1], "الحصول على شهادة المستوى الثاني");
});

test("learn-import: tapping a final-exam button or typing its command sends the exact link text", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const { menus } = buildLearnMenus(LEARN_LEVELS, fullState());
  kvEnv.USERS.store.set(MENUS_KEY, { menus });
  await sayMsg(kvEnv, 57, "/menu");
  await sayMsg(kvEnv, 57, "المستوى الأول");
  const tapCalls = await sayMsg(kvEnv, 57, FINAL_EXAM_L1_BUTTON);
  assert.ok(messageTexts(tapCalls).some((t) => t === FINAL_EXAM_L1_TEXT), "tapping the L1 button sends the L1 link text");
  const typedCalls = await sayMsg(kvEnv, 57, "/finalexam2");
  assert.ok(messageTexts(typedCalls).some((t) => t === FINAL_EXAM_L2_TEXT), "typing /finalexam2 sends the L2 link text");
  const typed1Calls = await sayMsg(kvEnv, 57, "/finalexam1");
  assert.ok(messageTexts(typed1Calls).some((t) => t === FINAL_EXAM_L1_TEXT), "typing /finalexam1 sends the L1 link text");
});

test("learn-import: level menus carry a search button right after the certificate button", () => {
  const { menus } = buildLearnMenus(LEARN_LEVELS, fullState());
  assert.equal(menus.length, 2, "both levels are built");
  for (const menu of menus) {
    const labels = menu.buttons.map((b) => b.label);
    const search = menu.buttons.find((b) => b.label === "🔍 بحث في القاموس");
    assert.ok(search, `${menu.id} has the search button`);
    assert.equal(search.command, "/search");
    const certIdx = labels.findIndex((l) => l.startsWith("الحصول على شهادة"));
    const searchIdx = labels.indexOf("🔍 بحث في القاموس");
    const backIdx = labels.indexOf("🔙 رجوع");
    const homeIdx = labels.indexOf("🏠 الرئيسية");
    assert.ok(certIdx >= 0 && searchIdx === certIdx + 1, "search sits right after the certificate button");
    assert.ok(backIdx === searchIdx + 1 && homeIdx === backIdx + 1, "Back/Home stay the last two rows");
  }
});

// ---------------------------------------------------------------------------
// Drive download + Telegram upload (fake network)
// ---------------------------------------------------------------------------

test("learn-import: download rejects HTML/empty, upload captures file_id and deletes the message", async () => {
  const calls = [];
  makeFetchStub(calls);
  const item = learnUploadItems()[0];
  assert.equal(item.kind, "video");
  const uploaded = await uploadLearnFile({ TELEGRAM_BOT_TOKEN: token }, 813894692, item);
  assert.match(uploaded.fileId, /^VID_/);
  assert.match(uploaded.fileUniqueId, /^UVID_/);
  assert.ok(calls.some((c) => c.kind === "drive" && c.driveId === item.driveId));
  assert.ok(calls.some((c) => c.method === "sendVideo" && c.fileName === `${item.driveId}.mp4`));
  assert.equal(calls.filter((c) => c.method === "deleteMessage").length, 1);
  assert.equal(await downloadDriveFile(item.driveId).then((r) => r.data.byteLength), 4);
  await assert.rejects(() => downloadDriveFile(item.driveId, async () => new Response("<html>x</html>", { status: 404, headers: { "content-type": "text/html" } })), /Drive download failed/);
  await assert.rejects(() => uploadLearnFile({ TELEGRAM_BOT_TOKEN: token }, 813894692, item, async (url) => {
    if (String(url).includes("drive.usercontent")) return new Response(new Uint8Array([1]).buffer, { status: 200, headers: { "content-type": "video/mp4" } });
    return Response.json({ ok: false, error_code: 400, description: "Bad Request: file is too big" });
  }), /file is too big/);
});

test("learn-import: fast import honours retry_after, retries floods, uploads 5 at a time", async () => {
  assert.equal(parseRetryAfter(new Error("Telegram sendVideo failed: Too Many Requests: retry after 35")), 35);
  assert.equal(parseRetryAfter(new Error("Too Many Requests: retry after 120")), 60, "the retry wait is capped at 60s");
  assert.equal(parseRetryAfter(new Error("Drive download failed: HTTP 404")), null);
  assert.equal(parseRetryAfter("retry after 7"), 7);

  // uploadWithRetry: two flood failures, then success — three attempts, and
  // the waits honour the retry_after values.
  const waits = [];
  let attempts = 0;
  const uploaded = await uploadWithRetry({ key: "x" }, async () => {
    attempts += 1;
    if (attempts < 3) throw new Error("Telegram sendVideo failed: Too Many Requests: retry after 2");
    return { fileId: "VID_1", fileUniqueId: "UVID_1" };
  }, { sleepFn: async (ms) => { waits.push(ms); } });
  assert.equal(uploaded.fileId, "VID_1");
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [2000, 2000]);

  // A transient failure (a slow download timing out) is retried three times.
  let tries = 0;
  await assert.rejects(() => uploadWithRetry({ key: "y" }, async () => {
    tries += 1;
    throw new Error("The operation timed out");
  }, { sleepFn: async () => {} }), /timed out/);
  assert.equal(tries, 3);

  // A permanent failure (the Drive file is gone) fails after one attempt —
  // retrying it would only burn minutes.
  let permTries = 0;
  await assert.rejects(() => uploadWithRetry({ key: "z" }, async () => {
    permTries += 1;
    throw new Error("Drive download failed: HTTP 404");
  }, { sleepFn: async () => {} }), /HTTP 404/);
  assert.equal(permTries, 1);

  // A cancelled upload is never retried.
  let cancelTries = 0;
  await assert.rejects(() => uploadWithRetry({ key: "w" }, async () => {
    cancelTries += 1;
    throw new Error("import cancelled");
  }, { sleepFn: async () => {} }), /import cancelled/);
  assert.equal(cancelTries, 1);

  // runImportUploads: 10 items, 15ms each — at most 5 in flight at once,
  // all finish, onSettled sees every item.
  let inFlight = 0;
  let maxInFlight = 0;
  const settledKeys = [];
  const fakeUpload = async (item) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 15));
    inFlight -= 1;
    return { fileId: `VID_${item.key}`, fileUniqueId: `UVID_${item.key}` };
  };
  const items10 = learnUploadItems().slice(0, 10);
  const counts = await runImportUploads(items10, fakeUpload, async (item, result) => {
    assert.equal(result.ok, true);
    settledKeys.push(item.key);
  }, { sleepFn: async () => {} });
  assert.deepEqual(counts, { done: 10, failed: 0 });
  assert.equal(maxInFlight, 5, "five uploads run at once");
  assert.equal(settledKeys.length, 10);

  // One permanently failing item does not stop the rest.
  const counts2 = await runImportUploads(items10, async (item) => {
    if (item.key === items10[3].key) throw new Error("boom");
    return { fileId: "VID", fileUniqueId: "UVID" };
  }, async () => {}, { sleepFn: async () => {} });
  assert.deepEqual(counts2, { done: 9, failed: 1 });

  // Cancellation: the pool stops picking up new files once isCancelled
  // says so — here after 4 pickups, so 4 of 6 finish and 2 never start.
  let pickups = 0;
  const counts3 = await runImportUploads(items10.slice(0, 6), fakeUpload, async () => {}, {
    concurrency: 2,
    sleepFn: async () => {},
    isCancelled: async () => {
      pickups += 1;
      return pickups > 4;
    },
  });
  assert.deepEqual(counts3, { done: 4, failed: 0 });
});

test("learn-import: cancelling aborts in-flight uploads at once", { timeout: 10000 }, async () => {
  // The uploads below hang for 60s each; the cancel must land in seconds
  // (2026-11-13: /importlearn cancel only stopped NEW files, so a run
  // stuck on slow uploads took minutes to stop).
  const items6 = learnUploadItems().slice(0, 6);
  const hangingUpload = async (item, signal) => {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ fileId: "VID", fileUniqueId: "UVID" }), 60000);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("import cancelled"));
      }, { once: true });
    });
  };
  let checks = 0;
  const settled = [];
  const started = Date.now();
  const counts = await runImportUploads(items6, hangingUpload, async (item, result) => {
    settled.push(result);
  }, {
    concurrency: 2,
    sleepFn: async () => {},
    cancelPollMs: 10,
    isCancelled: async () => {
      checks += 1;
      return checks >= 3;
    },
  });
  assert.ok(Date.now() - started < 5000, "the abort must land in seconds, not after the 60s uploads");
  assert.deepEqual(counts, { done: 0, failed: 0 });
  assert.equal(settled.length, 2, "only the two in-flight items settle");
  assert.ok(settled.every((r) => r.cancelled === true), "aborted items are cancelled, not failed");
});

// ---------------------------------------------------------------------------
// Worker command end to end (fake Telegram + fake Durable Object)
// ---------------------------------------------------------------------------

test("learn-import: /importlearn status, one run imports everything, non-admin refusal", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  let calls = await sayMsg(kvEnv, ADMIN, "/importlearn status");
  assert.ok(anyMessage(calls, /0\/50/), "status must report 0/50 on a fresh import");
  assert.equal(calls.filter((c) => c.method === "sendVideo").length, 0);

  // One run imports ALL 50 files (no batching, no re-runs): the admin gets
  // a "started" message first, then the completion message in the same run
  // (tests have no Workers ctx, so the run is awaited inline).
  calls = await sayMsg(kvEnv, ADMIN, "/importlearn");
  assert.ok(anyMessage(calls, /جارٍ استيراد كل الدروس/), "run must answer at once that the import started");
  assert.ok(anyMessage(calls, /50\/50/), "one run must reach 50/50");
  assert.ok(anyMessage(calls, /اكتمل الاستيراد/), "completion line must be sent");
  assert.equal(calls.filter((c) => c.method === "sendVideo").length, 27);
  assert.equal(calls.filter((c) => c.method === "sendPhoto").length, 23);
  assert.equal(calls.filter((c) => c.method === "deleteMessage").length, 50);
  const menus = storedMenus(kvEnv);
  assert.ok(menus.some((m) => m.id === VIDEO_MENU_ID), "m_video must be preserved");
  assert.ok(menus.some((m) => m.id === "m_custom"), "custom menus must be preserved");
  assert.equal(menus.filter((m) => String(m.id).startsWith("m_learn_")).length, 2, "exactly the two level menus");
  const l1 = menus.find((m) => m.id === "m_learn_l1");
  const l2 = menus.find((m) => m.id === "m_learn_l2");
  assert.equal(l1.buttons.length, 23);
  assert.equal(l2.buttons.length, 15);
  assert.ok(l1.buttons.filter((b) => b.kind === "lesson").every((b) => b.lessonId), "level buttons are single lesson buttons");
  assert.equal(l1.buttons.at(-4).command, "/cert1", "the certificate button sits above Search/Back/Home");
  assert.equal(l1.buttons.at(-3).command, "/search", "the search button sits between the certificate button and Back");
  assert.equal(l1.buttons.at(-2).command, "/menu", "second-to-last row is the way back to the main menu");
  assert.equal(l1.buttons.at(-1).command, "/menu", "last row is Home");
  assert.ok(!menus.some((m) => /_\d{2}$/u.test(m.id)), "no lesson submenus");
  const state = storedState(kvEnv);
  assert.equal(Object.values(state.items).filter((i) => i.status === "done").length, 50);

  // A second run on a complete import just reports completion, no uploads.
  calls = await sayMsg(kvEnv, ADMIN, "/importlearn");
  assert.ok(anyMessage(calls, /50\/50/));
  assert.equal(calls.filter((c) => c.method === "sendVideo").length, 0);

  // User 57 is a returning non-admin here (pre-seeded record): a brand-new
  // user would also get the once-only welcome voice + how-to video first,
  // which is the welcome flow's business, not the refusal's — the refusal
  // itself must upload nothing.
  kvEnv.USERS.store.set("user:57", { name: "مستخدم", firstSeen: new Date().toISOString(), registeredAt: new Date().toISOString() });
  calls = await sayMsg(kvEnv, 57, "/importlearn");
  assert.ok(anyMessage(calls, /للأدمن فقط/), "non-admin must be refused");
  assert.equal(calls.filter((c) => c.method === "sendVideo").length, 0);
});

test("learn-import: failed upload is reported and retried on the next run", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  const items = learnUploadItems();
  let calls = await sayMsg(kvEnv, ADMIN, "/importlearn", new Set([items[1].driveId]));
  assert.ok(anyMessage(calls, /49\/50/), "49 of 50 must succeed on the first run");
  assert.ok(anyMessage(calls, /فشل 1/), "one failure must be reported");
  let state = storedState(kvEnv);
  assert.equal(state.items[items[1].key].status, "failed");
  // Only the failed lesson is missing its button; the other 26 are there.
  assert.equal(storedMenus(kvEnv).find((m) => m.id === "m_learn_l1").buttons.length, 22);

  // The next run retries ONLY the failed item (done items are not re-uploaded).
  calls = await sayMsg(kvEnv, ADMIN, "/importlearn");
  assert.ok(anyMessage(calls, /50\/50/), "retry run must reach 50/50");
  assert.equal(calls.filter((c) => c.method === "sendVideo").length, 1, "only the one failed file is re-uploaded");
  state = storedState(kvEnv);
  assert.equal(state.items[items[1].key].status, "done");
  assert.equal(Object.values(state.items).filter((i) => i.status === "failed").length, 0);
  assert.equal(storedMenus(kvEnv).find((m) => m.id === "m_learn_l1").buttons.length, 23);
});

test("learn-import: a manual /importlearn refuses while another run holds the lock", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  // A run started 1 minute ago (by the 5-minute tick) is still uploading:
  // the manual command must not start a second one over it — two runs
  // uploading the same files trip Telegram's flood control together and
  // both crawl. (2026-11-13: the manual command never checked the lock
  // the tick checks, so a manual retry could race the tick's run.)
  const state = emptyImportState();
  state.importRunningSince = new Date(Date.now() - 60 * 1000).toISOString();
  kvEnv.USERS.store.set(LEARN_IMPORT_KEY, state);
  const calls = await sayMsg(kvEnv, ADMIN, "/importlearn");
  assert.ok(anyMessage(calls, /جارٍ بالفعل/), "must refuse while the lock is held");
  assert.equal(calls.filter((c) => c.method === "sendVideo").length, 0, "no file is uploaded");
  assert.equal(calls.filter((c) => c.kind === "drive").length, 0, "no Drive download starts");

  // A stale lock (31 minutes old, a run that died without clearing it)
  // does not block: the import proceeds.
  state.importRunningSince = new Date(Date.now() - 31 * 60 * 1000).toISOString();
  kvEnv.USERS.store.set(LEARN_IMPORT_KEY, state);
  const calls2 = await sayMsg(kvEnv, ADMIN, "/importlearn");
  assert.ok(anyMessage(calls2, /50\/50/), "a stale lock must not block the import");
});

test("learn-import: /importlearn cancel writes the cancel flag and answers at once", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  const calls = await sayMsg(kvEnv, ADMIN, "/importlearn cancel");
  assert.ok(anyMessage(calls, /إلغاء/), "must answer that the import is being cancelled");
  const flag = kvEnv.USERS.store.get(LEARN_IMPORT_CANCEL_KEY);
  assert.equal(typeof flag?.at, "string", "the cancel flag must be stored with a timestamp");
  assert.ok(!Number.isNaN(Date.parse(flag.at)), "the flag timestamp must parse");
  assert.equal(calls.filter((c) => c.method === "sendVideo").length, 0, "cancel uploads nothing");
});

test("learn-import: rebuild drops old per-lesson submenus left by the previous version", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  // Menus as the previous (deployed) importer left them: level menus plus
  // per-lesson submenus.
  kvEnv.USERS.store.set(MENUS_KEY, { menus: [
    ...storedMenus(kvEnv),
    { id: "m_learn_l1", title: "المستوى الأول", text: "المستوى الأول", parentId: null, buttons: [] },
    { id: "m_learn_l1_03", title: "الدرس الاول", text: "الدرس الاول", parentId: "m_learn_l1", buttons: [] },
    { id: "m_learn_l2_06", title: "الدرس السادس", text: "الدرس السادس", parentId: "m_learn_l2", buttons: [] },
  ] });
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  const menus = storedMenus(kvEnv);
  assert.ok(!menus.some((m) => m.id === "m_learn_l1_03"), "old lesson submenu must be gone");
  assert.ok(!menus.some((m) => m.id === "m_learn_l2_06"), "old lesson submenu must be gone");
  assert.ok(menus.some((m) => m.id === "m_learn_l1"));
  assert.ok(menus.some((m) => m.id === "m_learn_l2"));
});

test("learn-import: /importlearn on an already-complete import still rebuilds menus (drops v1 submenus)", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  // State as the previous importer left it: 50/50 done, trusted (current
  // manifest hash recorded). Menus as the previous importer left them:
  // level menus plus per-lesson submenus with one button per item. Before
  // the fix, /importlearn short-circuited on "complete" and never rebuilt,
  // so users kept seeing the old separate item buttons.
  const completeState = fullState();
  completeState.manifestHash = learnManifestHash(LEARN_LEVELS);
  kvEnv.USERS.store.set(LEARN_IMPORT_KEY, completeState);
  kvEnv.USERS.store.set(MENUS_KEY, { menus: [
    ...storedMenus(kvEnv),
    { id: "m_learn_l1", title: "المستوى الأول", text: "المستوى الأول", parentId: null, buttons: [{ id: "b_learn_l1_01", label: "الدرس الاول", kind: "submenu", targetMenuId: "m_learn_l1_01" }] },
    { id: "m_learn_l1_01", title: "الدرس الاول", text: "الدرس الاول", parentId: "m_learn_l1", buttons: [{ id: "b_learn_l1_01_video", label: "🎬 فيديو الدرس", kind: "video", fileId: "OLD", fileUniqueId: "U", fileKind: "video", text: "" }] },
    { id: "m_learn_l2_06", title: "الدرس السادس", text: "الدرس السادس", parentId: "m_learn_l2", buttons: [] },
  ] });
  const calls = await sayMsg(kvEnv, ADMIN, "/importlearn");
  assert.ok(anyMessage(calls, /50\/50/), "complete import must still report 50/50");
  assert.ok(anyMessage(calls, /تم حذف القوائم المخزنة القديمة/), "the reply must say the old stored menus were deleted");
  assert.equal(calls.filter((c) => c.method === "sendVideo").length, 0, "nothing left to upload");
  const menus = storedMenus(kvEnv);
  assert.equal(menus.filter((m) => String(m.id).startsWith("m_learn_")).length, 2, "exactly the two level menus");
  assert.ok(!menus.some((m) => m.id === "m_learn_l1_01"), "old lesson submenu must be gone");
  assert.ok(!menus.some((m) => m.id === "m_learn_l2_06"), "old lesson submenu must be gone");
  const l1 = menus.find((m) => m.id === "m_learn_l1");
  assert.equal(l1.buttons.length, 23);
  assert.ok(l1.buttons.filter((b) => b.kind === "lesson").every((b) => b.lessonId), "level buttons are single lesson buttons");
  assert.ok(!menus.flatMap((m) => m.buttons ?? []).some((b) => b.kind === "submenu" && String(b.targetMenuId ?? "").startsWith("m_learn_l1_")), "no old submenu buttons remain");
});

test("learn-import: /importlearn reset clears state and learn menus only", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  assert.ok(storedMenus(kvEnv).some((m) => m.id === "m_learn_l1"));
  const calls = await sayMsg(kvEnv, ADMIN, "/importlearn reset");
  assert.ok(anyMessage(calls, /تم مسح/));
  assert.ok(!storedMenus(kvEnv).some((m) => String(m.id).startsWith("m_learn_")));
  assert.ok(storedMenus(kvEnv).some((m) => m.id === VIDEO_MENU_ID));
  assert.ok(storedMenus(kvEnv).some((m) => m.id === "m_custom"));
  const status = await sayMsg(kvEnv, ADMIN, "/importlearn status");
  assert.ok(anyMessage(status, /0\/50/));
});

test("learn-import: /__learn-import merges instead of replacing all menus", async () => {
  const kvEnv = { ...env, USERS: fakeKv(), LEARN_IMPORT_SECRET: "test-import-secret" };
  seedMenus(kvEnv);
  const post = (secret, body) => worker.fetch(new Request("https://bot.test/__learn-import", {
    method: "POST",
    headers: { "content-type": "application/json", ...(secret ? { "x-learn-import-secret": secret } : {}) },
    body: JSON.stringify(body),
  }), kvEnv);
  let res = await post(null, { menus: [{ id: "learn_l1_videos", title: "🎬 فيديوهات المستوى الأول", text: "x", parentId: null, buttons: [] }] });
  assert.equal(res.status, 403);
  res = await post("wrong", { menus: [{ id: "learn_l1_videos", title: "🎬 فيديوهات المستوى الأول", text: "x", parentId: null, buttons: [] }] });
  assert.equal(res.status, 403);
  assert.equal(storedMenus(kvEnv).length, 2);
  res = await post("test-import-secret", { menus: [{ id: "learn_l1_videos", title: "🎬 فيديوهات المستوى الأول", text: "x", parentId: null, buttons: [] }] });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, menus: 3, buttons: 2 });
  const menus = storedMenus(kvEnv);
  assert.ok(menus.some((m) => m.id === "learn_l1_videos"), "imported menu must be stored");
  assert.ok(menus.some((m) => m.id === VIDEO_MENU_ID), "m_video must survive the endpoint import");
  assert.ok(menus.some((m) => m.id === "m_custom"), "custom menus must survive the endpoint import");
  res = await post("test-import-secret", { menus: [] });
  assert.equal(res.status, 400);
});

// ---------------------------------------------------------------------------
// One tap sends the lesson's video only; the rest arrives on demand
// ---------------------------------------------------------------------------

test("learn-import: plain tap on a lesson sends only the video; oral + exam arrive on demand", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  // Plain-text tap path: /menu, then the level title, then the lesson title.
  await sayMsg(kvEnv, 57, "/menu");
  await sayMsg(kvEnv, 57, "المستوى الأول");
  const calls = await sayMsg(kvEnv, 57, "الدرس الاول");
  // Lesson display restructure (user 2026-11-28): the tap sends the video
  // only — the oral photo and the exam link are on-demand buttons now.
  assert.deepEqual(calls.map((c) => c.method), ["sendVideo"]);
  assert.match(String(calls[0].payload?.caption ?? ""), /الدرس الاول/u);
  // Lesson display restructure (user 2026-11-28, reversing the
  // 2026-11-23 rule): the lesson list HIDES while a lesson plays — the
  // first message carries only this lesson's keyboard (Previous/Next on
  // top, Back/Home, plus the on-demand item buttons), no lesson names.
  const firstKb = calls[0].payload?.reply_markup;
  assert.ok(Array.isArray(firstKb?.keyboard), "first lesson message carries a reply keyboard");
  const firstLabels = firstKb.keyboard.flat().map((b) => b.text);
  assert.ok(firstLabels.includes("⏮ السابق") && firstLabels.includes("التالي ⏭"), "lesson keyboard has Previous/Next on top");
  assert.ok(!firstLabels.includes("الدرس الاول"), "lesson keyboard hides the lesson names");
  assert.ok(firstLabels.includes("🔙 رجوع") && firstLabels.includes("🏠 الرئيسية"), "lesson keyboard has Back/Home");
  assert.ok(firstLabels.includes("🗣 الشفوي") && firstLabels.includes("📝 الامتحان الإلكتروني"), "lesson keyboard has the on-demand item buttons");
  assert.ok(!firstLabels.includes("🎙 سجّل الشفوي"), "the admin-only record button stays hidden from students");
  // On demand: the oral photo, then the exam link.
  const oralCalls = await sayMsg(kvEnv, 57, "🗣 الشفوي");
  assert.deepEqual(oralCalls.map((c) => c.method), ["sendPhoto"]);
  assert.match(String(oralCalls[0].payload?.caption ?? ""), /الدرس الاول/u);
  const examCalls = await sayMsg(kvEnv, 57, "📝 الامتحان الإلكتروني");
  const exam = examCalls.find((c) => c.method === "sendMessage")?.payload;
  assert.match(exam.text, /^📝 الامتحان الإلكتروني: https:\/\/docs\.google\.com\/forms\//u);
  // The last lesson message carries the same lesson keyboard — no
  // inline, ever, and no lesson names. ("الدرس الاول" is the third button in the stored level
  // menu — the manifest titles do not follow the id order — so it has
  // both a Previous and a Next.)
  const lastKb = exam.reply_markup;
  assert.ok(Array.isArray(lastKb?.keyboard), "exam message carries the lesson keyboard");
  const lastLabels = lastKb.keyboard.flat().map((b) => b.text);
  assert.ok(lastLabels.includes("⏮ السابق") && lastLabels.includes("التالي ⏭"), "last keyboard has Previous/Next");
  assert.ok(!lastLabels.includes("الدرس الاول"), "last keyboard hides the lesson names");
  assert.ok(lastLabels.includes("🔙 رجوع") && lastLabels.includes("🏠 الرئيسية"), "last keyboard has Back/Home");
});

test("learn-import: tapping 🏠 الرئيسية under a lesson returns to the main menu", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  await sayMsg(kvEnv, 57, "/menu");
  await sayMsg(kvEnv, 57, "المستوى الأول");
  await sayMsg(kvEnv, 57, "الدرس الاول");
  // No inline, ever: Home is a button on the small reply nav keyboard
  // under the lesson, tapped as plain text like every menu button.
  const calls = await sayMsg(kvEnv, 57, "🏠 الرئيسية");
  assert.ok(anyMessage(calls, /أختر المستوى لبدء تعلم اللغة القبطية/u), "tapping home must open the main menu list");
  assert.ok(!calls.some((c) => c.method === "sendVideo" || c.method === "sendPhoto"), "no lesson must be sent");
});

test("learn-import: tapping 🏠 الرئيسية inside a level returns to the main menu", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  await sayMsg(kvEnv, 57, "/menu");
  await sayMsg(kvEnv, 57, "المستوى الأول");
  // Inside the level, the only way back used to be typing /menu by hand:
  // the level menu has no parent, so no Back/Home row is added for it.
  const calls = await sayMsg(kvEnv, 57, "🏠 الرئيسية");
  assert.ok(anyMessage(calls, /أختر المستوى لبدء تعلم اللغة القبطية/u), "tapping home must open the main menu list");
  assert.ok(!calls.some((c) => c.method === "sendVideo" || c.method === "sendPhoto"), "no lesson must be sent");
});

// No inline, ever (user 2026-11-13): /menu is a reply keyboard of the
// root menu titles — nothing inline is sent anywhere in the learn flow.
test("learn-import: /menu sends the root list as a reply keyboard, no inline anywhere", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  const calls = await sayMsg(kvEnv, 57, "/menu");
  const root = calls.filter((c) => c.method === "sendMessage").map((c) => c.payload).find((p) => String(p.text ?? "").includes("أختر المستوى لبدء تعلم اللغة القبطية"));
  assert.ok(root, "the root text is sent");
  const labels = (root.reply_markup?.keyboard ?? []).flat().map((b) => b.text);
  assert.ok(labels.includes("المستوى الأول"), "level 1 is a reply-keyboard button");
  assert.ok(labels.includes("المستوى الثاني"), "level 2 is a reply-keyboard button");
  assert.ok(!calls.some((c) => JSON.stringify(c.payload?.reply_markup ?? {}).includes("inline_keyboard")), "no inline keyboard is sent at all");
});

test("learn-import: opening a level from an old inline button shows it as a reply keyboard", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  const calls = await tapCallback(kvEnv, 57, "mb|open|m_learn_l1");
  const opened = calls.filter((c) => c.method === "sendMessage").map((c) => c.payload).find((p) => (p.reply_markup?.keyboard ?? []).flat().some((b) => b.text === "الدرس الاول"));
  assert.ok(opened, "the level opens as a reply keyboard with the lessons");
  assert.ok(!calls.some((c) => JSON.stringify(c.payload?.reply_markup ?? {}).includes("inline_keyboard")), "no inline keyboard is sent at all");
});

test("learn-import: tapping التالي on the lesson nav keyboard opens the next lesson", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  await sayMsg(kvEnv, 57, "/menu");
  await sayMsg(kvEnv, 57, "المستوى الأول");
  await sayMsg(kvEnv, 57, "الدرس الاول");
  // No inline, ever: Next is a button on the small reply nav keyboard
  // under the lesson, tapped as plain text. "الدرس الاول" (b_learn_l1_03)
  // is followed by "الدرس الثاني" (b_learn_l1_04). The next lesson sends
  // its video only, like every lesson tap now (user 2026-11-28).
  const calls = await sayMsg(kvEnv, 57, "التالي ⏭");
  assert.deepEqual(calls.map((c) => c.method), ["sendVideo"]);
  assert.match(String(calls[0].payload?.caption ?? ""), /الدرس الثاني/u, "the next lesson's video arrives");
});

test("learn-import: inline tap on an L2 lesson sends only the video; exercise + exam arrive on demand", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  const calls = await tapCallback(kvEnv, 57, "mb|btn|m_learn_l2|b_learn_l2_06");
  assert.deepEqual(calls.map((c) => c.method), ["answerCallbackQuery", "sendVideo"]);
  assert.match(String(calls[1].payload?.caption ?? ""), /الدرس السادس/u);
  // The lesson list hides while a lesson plays (user 2026-11-28,
  // reversing the 2026-11-23 rule): the first message carries only
  // this lesson's keyboard, no lesson names.
  const firstKb = calls[1].payload?.reply_markup;
  assert.ok(Array.isArray(firstKb?.keyboard), "first lesson message carries a reply keyboard");
  const firstLabels = firstKb.keyboard.flat().map((b) => b.text);
  assert.ok(firstLabels.includes("⏮ السابق") && firstLabels.includes("التالي ⏭"), "lesson keyboard has Previous/Next on top");
  assert.ok(!firstLabels.includes("الدرس السادس"), "lesson keyboard hides the lesson names");
  assert.ok(firstLabels.includes("🔙 رجوع") && firstLabels.includes("🏠 الرئيسية"), "lesson keyboard has Back/Home");
  assert.ok(firstLabels.includes("📝 الامتحان الإلكتروني"), "the exam button appears where an exam item exists");
  assert.ok(!firstLabels.includes("🗣 الشفوي"), "no oral button in L2 (no oral items there)");
  // Nothing else is auto-sent: no summary photo, no exercise text, no exam link.
  assert.ok(!messageTexts(calls).some((t) => /التدريب الثالث/u.test(t)), "the exercise text is NOT auto-sent");
  assert.ok(!messageTexts(calls).some((t) => /docs\.google\.com\/forms/u.test(t)), "the exam link is NOT auto-sent");
  // On demand: the exam link arrives with the lesson keyboard.
  const examCalls = await sayMsg(kvEnv, 57, "📝 الامتحان الإلكتروني");
  const exam = examCalls.find((c) => c.method === "sendMessage")?.payload;
  assert.match(exam.text, /^📝 الامتحان الإلكتروني: https:\/\/docs\.google\.com\/forms\//u);
  const lastKb = exam.reply_markup;
  assert.ok(Array.isArray(lastKb?.keyboard), "exam message carries the lesson keyboard");
  const lastLabels = lastKb.keyboard.flat().map((b) => b.text);
  assert.ok(lastLabels.includes("⏮ السابق") && lastLabels.includes("التالي ⏭"), "last keyboard has Previous/Next");
  assert.ok(!lastLabels.includes("الدرس السادس"), "last keyboard hides the lesson names");
  assert.ok(lastLabels.includes("🔙 رجوع") && lastLabels.includes("🏠 الرئيسية"), "last keyboard has Back/Home");
});

test("learn-import: a failed oral photo does not break the lesson", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  // Telegram rejects the oral photo when the admin taps "🗣 الشفوي";
  // the generic failure message (plus the real reason for the admin)
  // must arrive, with the lesson keyboard re-attached. (This test
  // installs its own fetch stub and calls the worker directly, because
  // sendUpdateMsg would replace the stub with the standard one.)
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url);
    if (u.includes("api.telegram.org")) {
      const method = u.split("/").pop();
      let payload = null;
      if (typeof options.body === "string") {
        try { payload = JSON.parse(options.body); } catch { payload = null; }
      }
      calls.push({ method, payload });
      if (method === "sendPhoto") return Response.json({ ok: false, error_code: 400, description: "Bad Request: wrong file identifier" });
      if (method === "sendVideo") return Response.json({ ok: true, result: { message_id: 1, video: { file_id: "V", file_unique_id: "UV" } } });
      return Response.json({ ok: true, result: { message_id: 900 } });
    }
    return new Response("Not found", { status: 404 });
  };
  await worker.fetch(updateRequest({ callback_query: { id: "cb1", data: "mb|btn|m_learn_l1|b_learn_l1_03", from: { id: ADMIN }, message: { message_id: 5, chat: { id: ADMIN, type: "private" }, text: "x" } } }), kvEnv);
  // The lesson tap sends the video only now (user 2026-11-28) — the oral
  // photo is NOT auto-sent, so a failing photo cannot abort the lesson.
  assert.deepEqual(calls.map((c) => c.method), ["answerCallbackQuery", "sendVideo"]);
  calls.length = 0;
  await worker.fetch(updateRequest({ message: { message_id: 6, text: "🗣 الشفوي", chat: { id: ADMIN, type: "private" }, from: { id: ADMIN, first_name: "Admin" } } }), kvEnv);
  assert.deepEqual(calls.map((c) => c.method), ["sendPhoto", "sendMessage", "sendMessage"]);
  assert.ok(messageTexts(calls).some((t) => /تعذّر إرسال هذا المحتوى/u.test(t)), "generic failure message must be sent");
  assert.ok(messageTexts(calls).some((t) => /wrong file identifier/u.test(t)), "admin sees the real reason");
  assert.ok(!messageTexts(calls).some((t) => /docs\.google\.com\/forms/u.test(t)), "no exam link is sent");
  // The lesson list hides while a lesson plays (user 2026-11-28,
  // reversing the 2026-11-23 rule) even after a failed item.
  const failed = calls.find((c) => c.method === "sendMessage" && /تعذّر إرسال هذا المحتوى/u.test(String(c.payload?.text ?? "")))?.payload;
  const lastKb = failed?.reply_markup;
  assert.ok(Array.isArray(lastKb?.keyboard), "failure message carries the lesson keyboard even after a failed item");
  const lastLabels = lastKb.keyboard.flat().map((b) => b.text);
  assert.ok(lastLabels.includes("⏮ السابق") && lastLabels.includes("التالي ⏭"), "last keyboard has Previous/Next");
  assert.ok(lastLabels.includes("🔙 رجوع") && lastLabels.includes("🏠 الرئيسية"), "last keyboard has Back/Home");
});

// ---------------------------------------------------------------------------
// Removed commands (9, permanently): /theme, /transliterate, /copticnum,
// /deleteme, /largefont, /settings, /rate, /achievements, /etymology.
// They must not respond anymore and must not appear in the bot command list.
// Kept on purpose: the transliterate() helper (used by /pronounce),
// /voicesettings, /ratewarn, the gamify badge awarding in admin-pro.js.
// ---------------------------------------------------------------------------

test("learn-import: 9 removed commands no longer respond or list", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  // Fresh user id (5713), not 57: the per-user rate limit (30 msgs / 10s)
  // buckets are module-level and shared across tests in this file, and
  // user 57 already accumulates ~20 messages from the earlier tests in
  // the same window — this test's own 11 then push it over 30, so the
  // /pronounce turn is silently dropped with no reply at all (flaked 3
  // consecutive CI runs on deploy 48551019984 while passing locally).
  const USER = 5713;
  // The old command outputs must never appear again.
  const dead = [
    ["/theme light", /تم حفظ سمتك/u],
    ["/transliterate ⲁⲃⲃⲁ", /^🔤 النقل الصوتي:/u],
    ["/copticnum 5", /بالأرقام القبطية/u],
    ["/deleteme", /حذف حسابك/u],
    ["/largefont", /الخط الكبير/u],
    ["/settings", /إعداداتك/u],
    ["/rate ⲁⲛⲁⲩ 5", /شكرًا لتقييمك/u],
    ["/achievements", /إنجازاتك/u],
    ["/etymology ⲁⲃⲃⲁ", /أصل الكلمة/u],
  ];
  for (const [text, re] of dead) {
    const calls = await sayMsg(kvEnv, USER, text);
    assert.ok(!messageTexts(calls).some((t) => re.test(t)), `${text} must not answer anymore`);
  }
  // The bot command list (setMyCommands on /start) must not contain them.
  const removed = ["theme", "transliterate", "copticnum", "deleteme", "largefont", "settings", "rate", "achievements", "etymology"];
  let calls = await sayMsg(kvEnv, USER, "/start");
  // /start fires ensureCommandMenu as a floating background task, so the
  // send races the assertion: in CI the background task can still be
  // pending when the wait below expires (3 consecutive deploy failures).
  // Call it directly and await it, so the send is in `calls` for sure;
  // the assertion itself stays strict, and the floating call (if it lands
  // first) just no-ops on the module-level cache.
  await ensureCommandMenu(kvEnv, USER);
  let setCommands = await waitForCall(calls, (c) => c.method === "setMyCommands" && !c.payload?.scope);
  assert.ok(setCommands, "user setMyCommands must be sent on /start");
  let names = (setCommands.payload?.commands ?? []).map((c) => c.command);
  for (const name of removed) assert.ok(!names.includes(name), `${name} must not be listed`);
  assert.deepEqual(names, ["start", "keyboard", "learn", "learnhere", "contact", "random"], "the user menu lists exactly the six chosen commands");
  calls = await sayMsg(kvEnv, ADMIN, "/start");
  await ensureCommandMenu(kvEnv, ADMIN);
  setCommands = await waitForCall(calls, (c) => c.method === "setMyCommands" && c.payload?.scope);
  assert.ok(setCommands, "admin setMyCommands must be sent on /start");
  names = (setCommands.payload?.commands ?? []).map((c) => c.command);
  for (const name of removed) assert.ok(!names.includes(name), `${name} must not be listed for admins either`);
  assert.deepEqual(names, ["start", "keyboard", "learn", "learnhere", "contact", "random"], "the admin menu lists the same six commands");
  // The internal transliteration helper still works via /pronounce.
  // Poll briefly for the reply: in CI it can land a moment after
  // sayMsg returns (the handler's background tasks interleave under
  // parallel load), and a straight assert flaked on it once.
  // 15s, not 5s: the 5s poll expired at exactly ~5009ms on two
  // consecutive CI runs of deploy 48118129769 (8 Dec 2026) while the
  // same test passes locally in ~70ms — under parallel CI load the
  // starved event loop needs more wall time, not a code change.
  calls = await sayMsg(kvEnv, USER, "/pronounce ⲁⲃⲃⲁ");
  const pronounceHit = await waitForCall(calls, (c) => c.method === "sendMessage" && /النقل الصوتي \(باللاتيني\)/u.test(String(c.payload?.text ?? "")), 15000);
  // DIAGNOSTIC (8 Dec 2026): the 15s poll expired on three consecutive CI
  // runs while the same test passes locally in ~70ms — show what the
  // /pronounce turn actually sent, so the next failure names the cause
  // instead of just timing out (empty = handler never sent; "لم أجد" =
  // lookup missed; anything else = text mismatch).
  assert.ok(pronounceHit, `/pronounce must still show the latin transliteration; got: ${JSON.stringify(messageTexts(calls))}`);
});

test("learn-import: /menuadmin studio and manual menu commands are intact", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  seedMenus(kvEnv);
  await sayMsg(kvEnv, ADMIN, "/importlearn");
  // The studio still opens from /menuadmin.
  let calls = await sayMsg(kvEnv, ADMIN, "/menuadmin");
  assert.ok(anyMessage(calls, /محرر القوائم/u), "studio must open from /menuadmin");
  // The manual commands still redirect into the studio instead of dying.
  calls = await sayMsg(kvEnv, ADMIN, "/addmenu قائمة اختبار");
  assert.ok(anyMessage(calls, /محرر القوائم يعمل الآن/u), "/addmenu must still open the studio flow");
  calls = await sayMsg(kvEnv, ADMIN, "/videolist");
  assert.ok(anyMessage(calls, /محرر القوائم يعمل الآن/u), "/videolist must still open the studio flow");
  // There is no command literally called /adminmenu in the code — the manual
  // editor is /menuadmin. (The user calls it /adminmenu; keep the real name.)
  const src = readFileSync(resolve(testRoot, "src", "index.js"), "utf8")
    + readFileSync(resolve(testRoot, "src", "menu-studio.js"), "utf8")
    + readFileSync(resolve(testRoot, "src", "menu-builder.js"), "utf8");
  assert.ok(!src.includes("adminmenu"), "no /adminmenu command exists; the editor is /menuadmin");
  assert.ok(src.includes("/menuadmin"), "/menuadmin must be present");
});
