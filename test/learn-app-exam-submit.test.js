// learn-app exam submission through the central Apps Script (2026-11-30):
// the app follows the Android app's flow — live questions WITH the
// answer key from ?action=getQuestions, a locally computed score, and
// a POST to ?action=submitExam, which appends the row to the Form's own
// linked response sheet. The Form itself is never submitted (it
// requires sign-in; the old anonymous formResponse POST was rejected
// with 401 and the no-cors fetch could not even see the rejection).
// The module is a classic browser script (window.ExamSubmit), so the
// tests load it with node:vm instead of importing it.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const testRoot = fileURLToPath(new URL("..", import.meta.url));

function loadExamSubmit() {
  const code = readFileSync(resolve(testRoot, "learn-app", "exam-submit.js"), "utf8");
  const sandbox = { module: { exports: {} }, window: undefined };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.module.exports;
}

const ExamSubmit = loadExamSubmit();

// Values built inside the vm realm carry the vm's Object/Array
// prototypes, so strict deep-equality against test-realm literals
// fails on prototypes alone — normalize through JSON first.
const norm = (v) => JSON.parse(JSON.stringify(v));

// Live ?action=getQuestions payload for exam 1 (verified against the
// deployed script 2026-11-30): 1 TEXT code question + 6 CHOICE,
// 2 points each, correctValue present.
const LIVE_QUESTIONS = [
  { id: "1022306944", title: "ادخل الرقم الكودي (لانشاء رقمك الكودي الجديد اضغط هنا)", type: "TEXT", choices: [], correctValue: null, points: 0 },
  { id: "1691594610", title: "كم عدد الحروف القبطية المتحركة؟", type: "CHOICE", choices: ["32", "8", "7"], correctValue: "7", points: 2 },
  { id: "2143906641", title: "نطق هذة الكلمة (ⲛⲁⲥⲁ)", type: "CHOICE", choices: ["أسان", "ناسا", "سان"], correctValue: "ناسا", points: 2 },
  { id: "861125327", title: "حرف ⲁ  حرف متحرك للكسر", type: "CHOICE", choices: ["صحيح", "خطأ"], correctValue: "خطأ", points: 2 },
  { id: "757360773", title: "كلمة (ناس) بالقبطي المعرب، تُكتب بحروف القبطي:", type: "CHOICE", choices: ["Ⲛⲁⲥ", "Ⲛⲁⲛ", "Ⲥⲁⲛ"], correctValue: "Ⲛⲁⲥ", points: 2 },
  { id: "923666738", title: "Ⲁⲛ معناها بالعربية", type: "CHOICE", choices: ["لا", "عفوا", "نعم"], correctValue: "لا", points: 2 },
  { id: "402501340", title: "كل حروف اللغة القبطية لها صوت واحد فقط.", type: "CHOICE", choices: ["صحيح", "خطأ"], correctValue: "خطأ", points: 2 },
];

// Baked exams.json questions for the same form: the script returns no
// image, required flag, link or validation, so those come from here
// (matched by title).
const BAKED_QUESTIONS = [
  { entryId: 962273072, title: "ادخل الرقم الكودي (لانشاء رقمك الكودي الجديد اضغط هنا)", type: 0, typeName: "short text", imageId: null, link: "https://is.gd/Coptic_Code2", required: true, validation: { kind: "regex", pattern: "(44502222|66901233)", errorText: "الرقم الكودي غير صحيح" } },
  { entryId: 1691594610, title: "كم عدد الحروف القبطية المتحركة؟", type: 2, typeName: "multiple choice", imageId: "1AbC_image_id", link: null, required: true, validation: null },
  { entryId: 2143906641, title: "نطق هذة الكلمة (ⲛⲁⲥⲁ)", type: 2, typeName: "multiple choice", imageId: null, link: null, required: true, validation: null },
];

test("learn-app exam-submit: script URL and viewform URL", () => {
  assert.ok(ExamSubmit.LEARN_SCRIPT_URL.startsWith("https://script.google.com/macros/s/"), "central Apps Script URL");
  assert.ok(ExamSubmit.LEARN_SCRIPT_URL.includes("AKfycbz5KnoKYSa1cJAtMg4jZ2n5Rh5zlX3e1zXJG17saKB_4lj8KZYblVh26sH0DntSqfOFZg"), "same deployment the Android app calls");
  assert.equal(
    ExamSubmit.examViewformUrl("1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg"),
    "https://docs.google.com/forms/d/1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg/viewform",
  );
});

test("learn-app exam-submit: mapScriptQuestions maps live types and carries baked fields", () => {
  const mapped = ExamSubmit.mapScriptQuestions(LIVE_QUESTIONS, BAKED_QUESTIONS);
  assert.equal(mapped.length, 7, "all live questions map");
  assert.deepEqual(norm(mapped.map((q) => q.type)), [0, 2, 2, 2, 2, 2, 2], "TEXT -> 0, CHOICE -> 2");
  assert.equal(mapped[0].entryId, "1022306944", "entry id is the live item id");
  assert.equal(mapped[0].link, "https://is.gd/Coptic_Code2", "code question keeps its baked link");
  assert.equal(mapped[0].validation.kind, "regex", "code question keeps its baked validation");
  assert.equal(mapped[1].imageId, "1AbC_image_id", "question image comes from the baked match by title");
  assert.equal(mapped[1].correctValue, "7", "answer key comes from the live list");
  assert.equal(mapped[1].points, 2, "points come from the live list");
  assert.equal(mapped[3].required, true, "required defaults to true when the baked list has no match");
  assert.equal(mapped[3].imageId, null, "no baked match means no image");
});

test("learn-app exam-submit: mapScriptQuestions drops unknown types and title-less rows", () => {
  const mapped = ExamSubmit.mapScriptQuestions([
    { id: "1", title: "A video question", type: "VIDEO", choices: [], correctValue: null, points: 0 },
    { id: "2", title: "", type: "TEXT", choices: [], correctValue: null, points: 0 },
    { id: "3", title: "Pick two", type: "CHECKBOX", choices: ["أ", "ب"], correctValue: "أ, ب", points: 2 },
  ], []);
  assert.equal(mapped.length, 1, "only the checkbox survives");
  assert.equal(mapped[0].type, 3, "CHECKBOX -> 3");
  assert.deepEqual(norm(mapped[0].options), ["أ", "ب"]);
});

test("learn-app exam-submit: computeLocalScore matches the Android scoring", () => {
  const mapped = ExamSubmit.mapScriptQuestions(LIVE_QUESTIONS, BAKED_QUESTIONS);
  const allCorrect = {
    "كم عدد الحروف القبطية المتحركة؟": "7",
    "نطق هذة الكلمة (ⲛⲁⲥⲁ)": "ناسا",
    "حرف ⲁ  حرف متحرك للكسر": "خطأ",
    "كلمة (ناس) بالقبطي المعرب، تُكتب بحروف القبطي:": "Ⲛⲁⲥ",
    "Ⲁⲛ معناها بالعربية": "لا",
    "كل حروف اللغة القبطية لها صوت واحد فقط.": "خطأ",
  };
  assert.deepEqual(norm(ExamSubmit.computeLocalScore(mapped, allCorrect)), { count: 12, total: 12, text: "12 / 12" }, "all correct is full marks");
  const oneWrong = { ...allCorrect, "كم عدد الحروف القبطية المتحركة؟": "8" };
  assert.deepEqual(norm(ExamSubmit.computeLocalScore(mapped, oneWrong)), { count: 10, total: 12, text: "10 / 12" }, "one wrong answer loses its 2 points");
  assert.deepEqual(norm(ExamSubmit.computeLocalScore(mapped, {})), { count: 0, total: 12, text: "0 / 12" }, "no answers, full total still counts");
  // The code question carries 0 points, so it can never change the score.
  const withCode = { ...allCorrect, "ادخل الرقم الكودي (لانشاء رقمك الكودي الجديد اضغط هنا)": "44502222" };
  assert.deepEqual(norm(ExamSubmit.computeLocalScore(mapped, withCode)), { count: 12, total: 12, text: "12 / 12" });
});

test("learn-app exam-submit: computeLocalScore grades checkboxes regardless of pick order", () => {
  const questions = [{ title: "Pick two", type: 3, correctValue: "أ, ب", points: 2 }];
  assert.deepEqual(norm(ExamSubmit.computeLocalScore(questions, { "Pick two": "ب, أ" })), { count: 2, total: 2, text: "2 / 2" }, "reversed pick order still counts");
  assert.deepEqual(norm(ExamSubmit.computeLocalScore(questions, { "Pick two": "أ" })), { count: 0, total: 2, text: "0 / 2" }, "a partial pick is wrong");
});

test("learn-app exam-submit: buildExamSubmission matches the Android payload", () => {
  const sub = ExamSubmit.buildExamSubmission({
    code: "44502222",
    examUrl: "https://docs.google.com/forms/d/1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg/viewform",
    answers: [{ title: "Q1", answer: "7" }],
    localScoreText: "12 / 12",
    level: "المستوى الأول",
  });
  assert.equal(sub.action, "submitExam");
  assert.ok(String(sub.submissionId).endsWith("_44502222"), "submission id carries the code (dedup key)");
  assert.equal(sub.email, "44502222", "the code travels as email, like the Android app");
  assert.equal(sub.examUrl, "https://docs.google.com/forms/d/1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg/viewform");
  assert.equal(sub.answers, JSON.stringify([{ title: "Q1", answer: "7" }]), "answers are a JSON string of title/answer pairs");
  assert.equal(sub.localScore, "12 / 12");
  assert.equal(sub.level, "المستوى الأول");
  assert.ok(!("targetSheetUrl" in sub) && !("targetSheetName" in sub), "no target sheet is invented — the script finds the Form's linked sheet from examUrl");
});

test("learn-app exam-submit: examSubmitOutcome maps every script reply", () => {
  assert.deepEqual(ExamSubmit.examSubmitOutcome({ success: true, score: "12 / 12", recordedIn: "Form Responses 1", method: "form_destination" }).kind, "success");
  assert.deepEqual(ExamSubmit.examSubmitOutcome({ success: true, already_processed: true }).kind, "success", "a repeat submissionId is already recorded — still success");
  const already = ExamSubmit.examSubmitOutcome({ success: false, already_submitted: true, error: "لقد قمت بحل هذا الامتحان مسبقاً" });
  assert.equal(already.kind, "already");
  assert.equal(already.message, "لقد قمت بحل هذا الامتحان مسبقاً");
  assert.equal(ExamSubmit.examSubmitOutcome({ success: false, error: "Radical Failure: boom" }).kind, "error");
  assert.equal(ExamSubmit.examSubmitOutcome({ error: "Missing Submission ID" }).kind, "error");
  assert.equal(ExamSubmit.examSubmitOutcome(null).kind, "error");
  assert.equal(ExamSubmit.examSubmitOutcome({}).kind, "error");
});

test("learn-app exam-submit: fetchExamQuestions resolves live questions and rejects bad payloads", async () => {
  const okFetch = async () => ({ json: async () => ({ title: "الامتحان الأول", questions: LIVE_QUESTIONS }) });
  const questions = await ExamSubmit.fetchExamQuestions(okFetch, "1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg");
  assert.equal(questions.length, 7);
  await assert.rejects(ExamSubmit.fetchExamQuestions(async () => ({ json: async () => ({ error: "Form not found" }) }), "bad"), "script error rejects");
  await assert.rejects(ExamSubmit.fetchExamQuestions(async () => ({ json: async () => ({ questions: [] }) }), "bad"), "empty questions reject");
  await assert.rejects(ExamSubmit.fetchExamQuestions(async () => { throw new Error("offline"); }, "bad"), "a failed fetch rejects — the exam never opens on stale data");
});

test("learn-app exam-submit: postExamSubmission posts text/plain and maps the reply", async () => {
  const calls = [];
  const okFetch = async (url, opts) => {
    calls.push({ url, opts });
    return { json: async () => ({ success: true, score: "12 / 12", recordedIn: "Form Responses 1", method: "form_destination" }) };
  };
  const outcome = await ExamSubmit.postExamSubmission(okFetch, {
    action: "submitExam", submissionId: "1_44502222", examUrl: "https://docs.google.com/forms/d/X/viewform",
    email: "44502222", answers: "[]", localScore: "12 / 12", level: "المستوى الأول",
  });
  assert.equal(outcome.kind, "success");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(ExamSubmit.LEARN_SCRIPT_URL + "?action=submitExam"), "POST goes to the script, never to formResponse");
  assert.equal(calls[0].opts.method, "POST");
  assert.equal(calls[0].opts.headers["Content-Type"], "text/plain", "simple request — no preflight, Apps Script answers no OPTIONS");
  assert.equal(JSON.parse(calls[0].opts.body).action, "submitExam");

  const alreadyFetch = async () => ({ json: async () => ({ success: false, already_submitted: true, error: "لقد قمت بحل هذا الامتحان مسبقاً" }) });
  assert.equal((await ExamSubmit.postExamSubmission(alreadyFetch, {})).kind, "already");
  await assert.rejects(ExamSubmit.postExamSubmission(async () => { throw new Error("offline"); }, {}), "a transport failure rejects — the app keeps the form and shows a retry error, never a false success");
});
