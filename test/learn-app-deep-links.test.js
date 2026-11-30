// Deep links into the learning web app (2026-11-30): hash routes so a
// link opens the app at a specific place instead of the home screen —
// #/lesson/<id>, #/final/1|2, #/level/1|2. The fragment never reaches
// the server, so the Worker serves the same HTML for every /learn-app/
// URL and the app routes on the client. The final-exam link goes
// through the same code prompt + server-side gate as the in-app trophy
// button — never around it. An unknown route (or unknown lesson id)
// falls back to home, never a blank screen.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const testRoot = fileURLToPath(new URL("..", import.meta.url));
const appHtml = readFileSync(resolve(testRoot, "public", "learn-app", "index.html"), "utf8");

// The router's pure functions live inside the app's IIFE, so the test
// extracts them between their marker comments and runs them in a vm
// sandbox — real behavioral tests, not marker assertions.
const ROUTER_START = "// -- DEEP-LINK ROUTER (pure functions; extracted by test/learn-app-deep-links.test.js) --";
const ROUTER_END = "// -- /DEEP-LINK ROUTER --";
const routerStart = appHtml.indexOf(ROUTER_START);
const routerEnd = appHtml.indexOf(ROUTER_END);
assert.ok(routerStart !== -1 && routerEnd > routerStart, "router block markers present in index.html");
const routerCode = appHtml.slice(routerStart + ROUTER_START.length, routerEnd);
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(routerCode, sandbox);
const { parseRoute, routeHash } = sandbox;

// Values built inside the vm realm carry the vm's Object prototypes, so
// strict deep-equality against test-realm literals fails on prototypes
// alone — normalize through JSON first.
const norm = (v) => JSON.parse(JSON.stringify(v));

test("learn-app deep links: no hash (or empty) is home", () => {
  assert.deepEqual(norm(parseRoute("")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/")), { kind: "home" });
  assert.deepEqual(norm(parseRoute(null)), { kind: "home" });
  assert.deepEqual(norm(parseRoute(undefined)), { kind: "home" });
});

test("learn-app deep links: level routes", () => {
  assert.deepEqual(norm(parseRoute("#/level/1")), { kind: "level", level: 1 });
  assert.deepEqual(norm(parseRoute("#/level/2")), { kind: "level", level: 2 });
  assert.deepEqual(norm(parseRoute("#/level/3")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/level/0")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/level/x")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/level/")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/level/1/extra")), { kind: "home" });
});

test("learn-app deep links: final-exam routes", () => {
  assert.deepEqual(norm(parseRoute("#/final/1")), { kind: "final", level: 1 });
  assert.deepEqual(norm(parseRoute("#/final/2")), { kind: "final", level: 2 });
  assert.deepEqual(norm(parseRoute("#/final/3")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/final/")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/final/1/extra")), { kind: "home" });
});

test("learn-app deep links: lesson routes", () => {
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l1_03")), { kind: "lesson", lessonId: "m_learn_l1_03" });
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l2_06")), { kind: "lesson", lessonId: "m_learn_l2_06" });
  assert.deepEqual(norm(parseRoute("#/lesson/")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/lesson")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l1_03/extra")), { kind: "home" });
  // A malformed percent-escape never throws — it is home.
  assert.deepEqual(norm(parseRoute("#/lesson/%ZZ")), { kind: "home" });
});

test("learn-app deep links: unknown hashes are home", () => {
  assert.deepEqual(norm(parseRoute("#/garbage")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/exam/1")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/LESSON/m_learn_l1_03")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/level")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/final")), { kind: "home" });
});

test("learn-app deep links: routeHash round-trips every valid route", () => {
  assert.equal(routeHash({ kind: "home" }), "");
  assert.equal(routeHash(parseRoute("#/level/1")), "#/level/1");
  assert.equal(routeHash(parseRoute("#/level/2")), "#/level/2");
  assert.equal(routeHash(parseRoute("#/final/1")), "#/final/1");
  assert.equal(routeHash(parseRoute("#/final/2")), "#/final/2");
  assert.equal(routeHash(parseRoute("#/lesson/m_learn_l1_03")), "#/lesson/m_learn_l1_03");
  assert.equal(routeHash(parseRoute("#/lesson/m_learn_l2_10")), "#/lesson/m_learn_l2_10");
  assert.equal(routeHash(null), "");
});

test("learn-app deep links: the app routes on load and on hashchange, and syncs the hash on navigation", () => {
  // Boot: the initial fragment is parsed and applied — a deep link
  // lands on its screen, no hash is home.
  assert.ok(appHtml.includes('applyRoute(parseRoute(window.location.hash || ""))'), "boot applies the initial hash route");
  // Browser Back/forward (or a pasted link) re-routes on hashchange.
  assert.ok(appHtml.includes('window.addEventListener("hashchange"'), "hashchange listener present");
  assert.ok(appHtml.includes('applyRoute(parseRoute(window.location.hash || ""))'), "hashchange applies the new route");
  // Every screen updates the address bar when the user navigates to it,
  // so any screen's link is copyable/shareable.
  assert.ok(appHtml.includes('syncHash({ kind: "home" })'), "home syncs the hash");
  assert.ok(appHtml.includes('syncHash({ kind: "level", level: li + 1 })'), "level syncs the hash");
  assert.ok(appHtml.includes('syncHash({ kind: "lesson", lessonId: id })'), "lesson syncs the hash");
  assert.ok(appHtml.includes('syncHash({ kind: "final", level: levelNum })'), "final exam syncs the hash");
  // pushState writes the fragment WITHOUT firing hashchange (no
  // self-routing loop); replaceState is for corrections (unknown
  // route/id) so Back never lands on a bad fragment.
  assert.ok(appHtml.includes("window.history.pushState"), "pushState for in-app navigation");
  assert.ok(appHtml.includes("window.history.replaceState"), "replaceState for corrections");
  assert.ok(appHtml.includes('syncHash({ kind: "home" }, true)'), "unknown routes are corrected in place");
});

test("learn-app deep links: the final-exam link goes through the same gate as the trophy button", () => {
  // applyRoute hands a final route to openFinalExam — the code prompt
  // + server-side completion check — never around it.
  assert.ok(appHtml.includes('if (route.kind === "final") {'), "final routes are a distinct kind");
  assert.ok(appHtml.includes("openFinalExam(route.level)"), "a final deep link opens the same gate as the button");
  // Lesson/level routes wait for the lesson data, and an unknown lesson
  // id (or level) falls back to home instead of a blank screen.
  assert.ok(appHtml.includes("if (!findLesson(route.lessonId))"), "unknown lesson id falls back to home");
  assert.ok(appHtml.includes("if (!(lessons.levels || [])[route.level - 1])"), "unknown level falls back to home");
  // The design and the flows the router sits on are untouched.
  assert.ok(appHtml.includes("levelPath"), "direction-1 level path intact");
  assert.ok(appHtml.includes("finalExamBtn"), "final-exam trophy button intact");
  assert.ok(appHtml.includes("openFinalExam"), "final-exam entry intact");
  assert.ok(appHtml.includes("renderFinalStep"), "final-exam wizard intact");
  assert.ok(appHtml.includes("data-quiz"), "oral-quiz entry intact");
  assert.ok(appHtml.includes("photoData"), "final-exam photo upload intact");
});
