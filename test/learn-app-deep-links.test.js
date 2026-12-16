// Deep links into the learning web app (2026-11-30): hash routes so a
// link opens the app at a specific place instead of the home screen —
// #/lesson/<id>, #/final/1|2, #/level/1|2 — and item routes one level
// deeper, straight to a thing INSIDE a lesson:
// #/lesson/<id>/exam (electronic exam), #/lesson/<id>/quiz (oral quiz),
// #/lesson/<id>/summary (summary photo), #/lesson/<id>/exercise.
// The fragment never reaches the server, so the Worker serves the same
// HTML for every /learn-app/ URL and the app routes on the client.
// Item routes go through the SAME gates the in-app taps use (the exam
// code gate, the quiz code gate) — never around them. An unknown route
// (or unknown lesson id, or a lesson without that item) falls back to
// the lesson view / home, never a blank screen.
//
// 2026-11-30 (revert): the user rejected both redesigns (level path,
// dark mode) — those stay out. 2026-12-16 he ordered a professional
// downloads-palette design with loaded fonts and animation instead.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const testRoot = fileURLToPath(new URL("..", import.meta.url));
const appHtml = readFileSync(resolve(testRoot, "public", "learn-app", "index.html"), "utf8");
const lessonsJson = JSON.parse(readFileSync(resolve(testRoot, "public", "learn-app", "lessons.json"), "utf8"));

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
const { parseRoute, routeHash, lessonHasItem } = sandbox;

// Values built inside the vm realm carry the vm's Object prototypes, so
// strict deep-equality against test-realm literals fails on prototypes
// alone — normalize through JSON first.
const norm = (v) => JSON.parse(JSON.stringify(v));

const findLesson = (id) => {
  for (const level of lessonsJson.levels) {
    for (const lesson of level.lessons) {
      if (lesson.id === id) return lesson;
    }
  }
  return null;
};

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

test("learn-app deep links: lesson-item routes", () => {
  // Lesson 1 (the first lesson with an exam + a quiz): both item routes parse.
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l1_03/exam")), { kind: "lessonItem", lessonId: "m_learn_l1_03", item: "exam" });
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l1_03/quiz")), { kind: "lessonItem", lessonId: "m_learn_l1_03", item: "quiz" });
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l2_01/summary")), { kind: "lessonItem", lessonId: "m_learn_l2_01", item: "summary" });
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l2_02/exercise")), { kind: "lessonItem", lessonId: "m_learn_l2_02", item: "exercise" });
  // Only the four item names are routes — anything else is home.
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l1_03/video")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l1_03/photo")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l1_03/")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l1_03/exam/more")), { kind: "home" });
  assert.deepEqual(norm(parseRoute("#/lesson/m_learn_l1_03/EXAM")), { kind: "home" });
  // A malformed percent-escape in an item route never throws.
  assert.deepEqual(norm(parseRoute("#/lesson/%ZZ/exam")), { kind: "home" });
});

test("learn-app deep links: lessonHasItem matches the real lesson data", () => {
  const l1First = findLesson("m_learn_l1_03"); // video + oral photo + exam
  assert.ok(lessonHasItem(l1First, "exam"), "L1 lesson 1 has an exam");
  assert.ok(lessonHasItem(l1First, "quiz"), "L1 lesson 1 has the oral quiz");
  assert.equal(lessonHasItem(l1First, "summary"), false, "L1 lesson 1 has no summary");
  assert.equal(lessonHasItem(l1First, "exercise"), false, "L1 lesson 1 has no exercise");
  const l2Second = findLesson("m_learn_l2_02"); // video + summary + exercise
  assert.ok(lessonHasItem(l2Second, "summary"), "L2 lesson 2 has a summary");
  assert.ok(lessonHasItem(l2Second, "exercise"), "L2 lesson 2 has an exercise");
  assert.equal(lessonHasItem(l2Second, "exam"), false, "L2 lesson 2 has no exam");
  assert.equal(lessonHasItem(l2Second, "quiz"), false, "L2 lesson 2 has no oral quiz");
  const l1VideoOnly = findLesson("m_learn_l1_01"); // video only
  assert.equal(lessonHasItem(l1VideoOnly, "exam"), false, "video-only lesson has no exam");
  assert.equal(lessonHasItem(l1VideoOnly, "quiz"), false, "video-only lesson has no quiz");
  assert.equal(lessonHasItem(l1VideoOnly, "summary"), false, "video-only lesson has no summary");
  assert.equal(lessonHasItem(l1VideoOnly, "exercise"), false, "video-only lesson has no exercise");
  assert.equal(lessonHasItem(null, "exam"), false, "no lesson, no item");
  assert.equal(lessonHasItem(l1First, "video"), false, "unknown item name is not an item");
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
  assert.equal(routeHash(parseRoute("#/lesson/m_learn_l1_03/exam")), "#/lesson/m_learn_l1_03/exam");
  assert.equal(routeHash(parseRoute("#/lesson/m_learn_l1_03/quiz")), "#/lesson/m_learn_l1_03/quiz");
  assert.equal(routeHash(parseRoute("#/lesson/m_learn_l2_01/summary")), "#/lesson/m_learn_l2_01/summary");
  assert.equal(routeHash(parseRoute("#/lesson/m_learn_l2_02/exercise")), "#/lesson/m_learn_l2_02/exercise");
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
  assert.ok(appHtml.includes('{ kind: "lesson", lessonId: id }'), "lesson syncs the hash (or its item hash on an item route)");
  assert.ok(appHtml.includes('syncHash({ kind: "final", level: levelNum })'), "final exam syncs the hash");
  // Item screens sync their own hash too, so the exam/quiz link is
  // copyable from inside the lesson as well.
  assert.ok(appHtml.includes('syncHash({ kind: "lessonItem", lessonId: id, item: "exam" })'), "exam tap syncs the item hash");
  assert.ok(appHtml.includes('syncHash({ kind: "lessonItem", lessonId: id, item: "quiz" })'), "quiz tap syncs the item hash");
  // pushState writes the fragment WITHOUT firing hashchange (no
  // self-routing loop); replaceState is for corrections (unknown
  // route/id) so Back never lands on a bad fragment.
  assert.ok(appHtml.includes("window.history.pushState"), "pushState for in-app navigation");
  assert.ok(appHtml.includes("window.history.replaceState"), "replaceState for corrections");
  assert.ok(appHtml.includes('syncHash({ kind: "home" }, true)'), "unknown routes are corrected in place");
});

test("learn-app deep links: the final-exam link goes through the same gate as the level button", () => {
  // applyRoute hands a final route to openFinalExam — the code prompt
  // + server-side completion check — never around it.
  assert.ok(appHtml.includes('if (route.kind === "final") {'), "final routes are a distinct kind");
  assert.ok(appHtml.includes("openFinalExam(route.level)"), "a final deep link opens the same gate as the button");
  // Lesson/level routes wait for the lesson data, and an unknown lesson
  // id (or level) falls back to home instead of a blank screen.
  assert.ok(appHtml.includes("if (!findLesson(route.lessonId))"), "unknown lesson id falls back to home");
  assert.ok(appHtml.includes("if (!(lessons.levels || [])[route.level - 1])"), "unknown level falls back to home");
});

test("learn-app deep links: item routes open through the same entries as the lesson view", () => {
  assert.ok(appHtml.includes('if (route.kind === "lessonItem") {'), "item routes are a distinct kind");
  assert.ok(appHtml.includes("openLessonItem(found.lesson, route)"), "item routes open through the item opener");
  // The lesson must actually have the item — otherwise the plain
  // lesson view, never a blank screen.
  assert.ok(appHtml.includes("if (!lessonHasItem(found.lesson, route.item))"), "missing item falls back to the lesson view");
  // exam: the same openExam the lesson button calls (code gate inside);
  // quiz: the same showOralQuiz the quiz button calls (code gate inside).
  assert.ok(appHtml.includes("openExam(fid, route.lessonId)"), "exam link opens the exam through the code gate");
  assert.ok(appHtml.includes("showOralQuiz(route.lessonId)"), "quiz link opens the quiz through the code gate");
  // summary/exercise are inline in the lesson view: the lesson opens
  // (keeping the item's own hash) and scrolls straight to the item.
  assert.ok(appHtml.includes("showLesson(route.lessonId, route)"), "inline items keep the item hash");
  assert.ok(appHtml.includes("scrollToLessonItem("), "inline items scroll to the item");
  assert.ok(appHtml.includes("data-item="), "item divs are tagged so they can be scrolled to");
  // The design and the flows the router sits on are untouched (original
  // design — see the revert test below).
  assert.ok(appHtml.includes("finalExamBtn"), "final-exam button intact");
  assert.ok(appHtml.includes("openFinalExam"), "final-exam entry intact");
  assert.ok(appHtml.includes("renderFinalStep"), "final-exam wizard intact");
  assert.ok(appHtml.includes("data-quiz"), "oral-quiz entry intact");
  assert.ok(appHtml.includes("photoData"), "final-exam photo upload intact");
});

test("learn-app: downloads-palette design, no rejected path/dark redesigns", () => {
  // 30 Nov 2026 the user rejected the Duolingo-path and dark redesigns.
  // 16 Dec 2026 he then ordered a professional downloads-palette design
  // with real loaded fonts (IBM Plex Arabic + his Naqlun Coptic) and
  // animation — that order supersedes the flat original, but the
  // rejected path layout and dark mode stay out.
  assert.ok(!appHtml.includes("levelPath"), "no Duolingo-style level path");
  assert.ok(!appHtml.includes("pathNode"), "no path nodes");
  assert.ok(!appHtml.includes("csava-veni-coptic"), "no csava font");
  assert.ok(!appHtml.includes("CopticWeb"), "no CopticWeb family");
  assert.ok(appHtml.includes("brandMark"), "Coptic brand mark in the top bar (16 Dec design)");
  assert.ok(appHtml.includes("Naqlun Coptic"), "his own Coptic font, correctly drawn");
  assert.ok(!appHtml.includes("prefers-color-scheme: dark"), "no dark-mode block");
  assert.ok(!appHtml.includes("@keyframes bob"), "no path bob animation");
  // Lesson list + hero remain the structure.
  assert.ok(appHtml.includes("lessonCard"), "original lesson list");
  assert.ok(appHtml.includes("<div class='heroMark'>"), "original hero mark (no Coptic font class)");
  assert.ok(appHtml.includes("تعلم اللغة القبطية"), "original title");
});
