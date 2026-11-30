// Final exam (الامتحان النهائي) in the learning web app (2026-11-30):
// the Android app's 3-step wizard, built on the live final forms.
// The fixtures are the REAL ?action=getQuestions responses for both
// final forms, captured live 2026-11-30 (L1 form
// 1GMgQMa2vFvyQ50Z5fwTwAZUgjaN7vzuqQ4cMIkmAbe8, 37 questions; L2 form
// 1RBY4P8_uBF9wyIf_yB3z8z8-6xceI7kbBbNkgU7Chgo, 38 questions), trimmed
// to title/type/choices/correctValue/points. The Apps Script fetch is
// mocked here; the live calls were verified separately before building.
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

const LIVE = JSON.parse(readFileSync(resolve(testRoot, "test", "fixtures", "final-exams-live.json"), "utf8"));

test("learn-app final-exam: FINAL_EXAMS are Android's exact forms and routing", () => {
  // The form URLs are the ones hardcoded in the Android app
  // (LearnCopticScreen.tsx openExam/mockItem).
  assert.equal(ExamSubmit.FINAL_EXAMS["1"].formId, "1GMgQMa2vFvyQ50Z5fwTwAZUgjaN7vzuqQ4cMIkmAbe8");
  assert.equal(ExamSubmit.FINAL_EXAMS["2"].formId, "1RBY4P8_uBF9wyIf_yB3z8z8-6xceI7kbBbNkgU7Chgo");
  // The titles are the bots' exact final-exam button wording.
  assert.equal(ExamSubmit.FINAL_EXAMS["1"].title, "الامتحان النهائي المستوى الأول");
  assert.equal(ExamSubmit.FINAL_EXAMS["2"].title, "الامتحان النهائي المستوى الثاني");
  // The target sheets are the ones the script's radical override
  // forces for finals (learn-coptic.gs handleSubmitExam).
  assert.equal(ExamSubmit.FINAL_EXAMS["1"].targetSheetUrl, "https://docs.google.com/spreadsheets/d/1V3N16W3523NQUQnLUq-a7_YPr9L-7lkHJq_AUefATcI/edit");
  assert.equal(ExamSubmit.FINAL_EXAMS["1"].targetSheetName, "Sheet1");
  assert.equal(ExamSubmit.FINAL_EXAMS["2"].targetSheetUrl, "https://docs.google.com/spreadsheets/d/1w9bJFNZjyDf6NHl5b20fEN3Gh72vA4ZoF48sdh6FYRk/edit");
  assert.equal(ExamSubmit.FINAL_EXAMS["2"].targetSheetName, "quiz4");
  assert.ok(ExamSubmit.examViewformUrl(ExamSubmit.FINAL_EXAMS["1"].formId).includes("1GMgQMa2vFvyQ50Z5fwTwAZUgjaN7vzuqQ4cMIkmAbe8"));
});

test("learn-app final-exam: field classification splits the live L1 form into 2 / 6 / 29", () => {
  const mapped = ExamSubmit.mapScriptQuestions(LIVE.L1.questions, []);
  assert.equal(mapped.length, 37);
  const split = ExamSubmit.splitFinalExamQuestions(mapped);
  assert.equal(split.step1.length, 2, "step 1 = code + password only");
  assert.equal(split.step2.length, 6, "step 2 = personal-info fields only");
  assert.equal(split.step3.length, 29, "step 3 = the exam questions only");
  assert.deepEqual(norm(split.step1.map((q) => q.title)), ["ادخل الرقم الكودي", "ادخل كلمة السر الخاصة بك"]);
  assert.deepEqual(norm(split.step2.map((q) => q.title)), [
    "الاسم ثلاثي باللغة العربية او القبطية:",
    "المحافظة:",
    "الدولة:",
    "السن:",
    "ماذا كان مستواك في اللغة القبطية قبل الدورة",
    "اكتب رسالة دعم وتشجيع ونصائح لخدام دورة تعلم اللغة القبطية وايضاً إن اعجبك شيء ما مختلف في هذه الدورة اكتبه 😍",
  ]);
  assert.ok(split.step3.every((q) => (q.points || 0) > 0), "every step-3 question is scored");
  assert.equal(split.step3.filter((q) => q.type === 3).length, 2, "the two CHECKBOX questions are in step 3");
  assert.equal(split.step3.reduce((a, q) => a + (q.points || 0), 0), 40, "the L1 final is out of 40");
});

test("learn-app final-exam: field classification splits the live L2 form into 2 / 6 / 30", () => {
  const mapped = ExamSubmit.mapScriptQuestions(LIVE.L2.questions, []);
  assert.equal(mapped.length, 38);
  const split = ExamSubmit.splitFinalExamQuestions(mapped);
  assert.equal(split.step1.length, 2);
  assert.equal(split.step2.length, 6);
  assert.equal(split.step3.length, 30);
  assert.deepEqual(norm(split.step1.map((q) => q.title)), ["ادخل الرقم الكودي", "ادخل كلمة السر"]);
  assert.ok(split.step2.some((q) => q.title.indexOf("الاسم ثلاثي") !== -1), "the name field is personal");
  assert.ok(split.step3.every((q) => (q.points || 0) > 0));
  assert.equal(split.step3.reduce((a, q) => a + (q.points || 0), 0), 40, "the L2 final is out of 40");
});

test("learn-app final-exam: classification badges are Android's", () => {
  assert.equal(ExamSubmit.classifyFinalQuestion("ادخل الرقم الكودي"), "code");
  assert.equal(ExamSubmit.classifyFinalQuestion("ادخل كلمة السر الخاصة بك"), "password");
  assert.equal(ExamSubmit.classifyFinalQuestion("الاسم ثلاثي باللغة العربية او القبطية:"), "personal");
  assert.equal(ExamSubmit.classifyFinalQuestion("المحافظة:"), "personal");
  assert.equal(ExamSubmit.classifyFinalQuestion("ماذا كان مستواك في اللغة القبطية قبل الدورة"), "personal");
  assert.equal(ExamSubmit.classifyFinalQuestion("كم عدد الحروف القبطية المتحركة؟"), "question");
  assert.equal(ExamSubmit.finalQuestionBadge("ادخل الرقم الكودي"), "التحقق");
  assert.equal(ExamSubmit.finalQuestionBadge("ادخل كلمة السر الخاصة بك"), "أمان");
  assert.equal(ExamSubmit.finalQuestionBadge("المحافظة:"), "بيانات");
  assert.equal(ExamSubmit.finalQuestionBadge("كم عدد الحروف القبطية المتحركة؟"), "ســــؤال");
});

test("learn-app final-exam: step-1 verification checks code and password independently, with Android's messages", () => {
  const creds = { codes: ["44502222", "66901233"], passwords: ["1234", "abcd"] };
  assert.deepEqual(norm(ExamSubmit.verifyFinalCredentials(creds, "44502222", "1234")), { ok: true, error: "" });
  // Numeric coercion: the sheet may hold the code/password as a number.
  assert.equal(ExamSubmit.verifyFinalCredentials({ codes: [44502222], passwords: [1234] }, "44502222", "1234").ok, true);
  // Each list is checked on its own: the right code + a password that
  // belongs to nobody still fails, and vice versa.
  assert.deepEqual(norm(ExamSubmit.verifyFinalCredentials(creds, "44502222", "zzzz")), { ok: false, error: "كلمة السر غير صحيحة." });
  assert.deepEqual(norm(ExamSubmit.verifyFinalCredentials(creds, "00000000", "1234")), { ok: false, error: "الرقم الكودي غير مصرح له أو غير موجود." });
  assert.deepEqual(norm(ExamSubmit.verifyFinalCredentials(creds, "", "1234")), { ok: false, error: "يرجى إدخال الرقم الكودي وكلمة السر." });
  assert.deepEqual(norm(ExamSubmit.verifyFinalCredentials(creds, "44502222", "")), { ok: false, error: "يرجى إدخال الرقم الكودي وكلمة السر." });
  assert.equal(ExamSubmit.verifyFinalCredentials({ error: "no data" }, "44502222", "1234").ok, false, "no credentials at all is a failure, never a pass");
  assert.equal(ExamSubmit.verifyFinalCredentials(null, "44502222", "1234").ok, false);
});

test("learn-app final-exam: the gate reads the certificate status (live shapes, 2026-11-30)", () => {
  // Test code 44502222, L1: exam 1 done, exams 2-9 + final missing.
  assert.deepEqual(norm(ExamSubmit.evaluateFinalGate(
    { success: true, isEligible: false, name: "ناسا", missingLessons: ["للامتحان الثاني", "للامتحان الثالث", "للامتحان الرابع", "للامتحان الخامس", "للامتحان السادس", "للامتحان السابع", "للامتحان الثامن", "للامتحان التاسع", "الامتحان النهائي"] }, "1")),
    { state: "locked", name: "ناسا", missing: ["للامتحان الثاني", "للامتحان الثالث", "للامتحان الرابع", "للامتحان الخامس", "للامتحان السادس", "للامتحان السابع", "للامتحان الثامن", "للامتحان التاسع"] });
  // Same code, L2: exam 1 done, exams 2-4 missing (the 4th IS the final).
  assert.deepEqual(norm(ExamSubmit.evaluateFinalGate(
    { success: true, isEligible: false, name: "ناسا", missingLessons: ["للامتحان الثاني", "للامتحان الثالث", "للامتحان الرابع"] }, "2")),
    { state: "locked", name: "ناسا", missing: ["للامتحان الثاني", "للامتحان الثالث"] });
  // Only the final missing -> the gate is open (both levels, with
  // their own final labels).
  assert.equal(ExamSubmit.evaluateFinalGate({ success: true, name: "ناسا", missingLessons: ["الامتحان النهائي"] }, "1").state, "open");
  assert.equal(ExamSubmit.evaluateFinalGate({ success: true, name: "ناسا", missingLessons: ["للامتحان الرابع"] }, "2").state, "open");
  // Certificate ready, or in the cert sheet with the certificate still
  // being extracted, or nothing missing at all -> already solved.
  assert.equal(ExamSubmit.evaluateFinalGate({ success: true, name: "ناسا", certificateUrl: "https://example.invalid/cert.jpg" }, "1").state, "solved");
  assert.equal(ExamSubmit.evaluateFinalGate({ success: true, name: "ناسا", statusMessage: "شهادتك قيد الاستخراج" }, "1").state, "solved");
  assert.equal(ExamSubmit.evaluateFinalGate({ success: true, name: "ناسا", missingLessons: [] }, "1").state, "solved");
  // An unknown code has everything missing -> locked (verified live
  // with 99999999: success true, name "", all lessons missing).
  assert.equal(ExamSubmit.evaluateFinalGate({ success: true, name: "", missingLessons: ["للامتحان الاول", "للامتحان الثاني", "الامتحان النهائي"] }, "1").state, "locked");
  assert.deepEqual(norm(ExamSubmit.evaluateFinalGate(null, "1")), { state: "error", name: "", missing: [] });
});

test("learn-app final-exam: credential + status fetches hit the script with the right actions", async () => {
  const calls = [];
  const fakeFetch = (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.searchParams.get("action") === "getFinalExamCredentials") {
      return Promise.resolve({ json: () => Promise.resolve({ codes: ["44502222"], passwords: ["1234"] }) });
    }
    if (u.searchParams.get("action") === "getCertificateFullStatus") {
      return Promise.resolve({ json: () => Promise.resolve({ success: true, name: "ناسا", missingLessons: ["الامتحان النهائي"] }) });
    }
    return Promise.reject(new Error("unexpected " + url));
  };
  const creds = await ExamSubmit.fetchFinalExamCredentials(fakeFetch, "1");
  assert.deepEqual(norm(creds), { codes: ["44502222"], passwords: ["1234"] });
  assert.ok(calls[0].includes("action=getFinalExamCredentials") && calls[0].includes("level=1"));
  const status = await ExamSubmit.fetchCertStatus(fakeFetch, "44502222", "2");
  assert.equal(status.name, "ناسا");
  assert.ok(calls[1].includes("action=getCertificateFullStatus") && calls[1].includes("code=44502222") && calls[1].includes("level=2"));
  await assert.rejects(ExamSubmit.fetchFinalExamCredentials(() => Promise.resolve({ json: () => Promise.resolve({ error: "boom" }) }), "1"));
  await assert.rejects(ExamSubmit.fetchCertStatus(() => Promise.resolve({ json: () => Promise.resolve({ success: false }) }), "44502222", "1"));
});

test("learn-app final-exam: the submission carries photoData + the final-exam routing fields; lesson submissions do not", () => {
  const sub = ExamSubmit.buildExamSubmission({
    code: "44502222",
    examUrl: ExamSubmit.examViewformUrl(ExamSubmit.FINAL_EXAMS["1"].formId),
    answers: [{ title: "ادخل الرقم الكودي", answer: "44502222" }],
    localScoreText: "40 / 40",
    level: "1",
    photoData: "iVBORw0KGgoAAAANSUhEUg==",
    targetSheetUrl: ExamSubmit.FINAL_EXAMS["1"].targetSheetUrl,
    targetSheetName: ExamSubmit.FINAL_EXAMS["1"].targetSheetName,
  });
  assert.equal(sub.action, "submitExam");
  assert.equal(sub.email, "44502222");
  assert.equal(sub.photoData, "iVBORw0KGgoAAAANSUhEUg==", "the raw base64 photo, no data-URL prefix");
  assert.equal(sub.targetSheetUrl, ExamSubmit.FINAL_EXAMS["1"].targetSheetUrl);
  assert.equal(sub.targetSheetName, "Sheet1");
  const lesson = ExamSubmit.buildExamSubmission({
    code: "44502222",
    examUrl: "https://docs.google.com/forms/d/1Gts_xgdk3-g7elOTmSXtpouZMvFVLwdQ4fleO3usLYg/viewform",
    answers: [{ title: "Q1", answer: "7" }],
    localScoreText: "12 / 12",
    level: "المستوى الأول",
  });
  assert.ok(!("photoData" in lesson) && !("targetSheetUrl" in lesson) && !("targetSheetName" in lesson), "lesson submissions are unchanged");
});

test("learn-app final-exam: score and model-answer review on the live L1 form", () => {
  const mapped = ExamSubmit.mapScriptQuestions(LIVE.L1.questions, []);
  const allCorrect = {};
  mapped.forEach((q) => { if (q.correctValue != null) allCorrect[q.title] = q.correctValue; });
  assert.deepEqual(norm(ExamSubmit.computeLocalScore(mapped, allCorrect)), { count: 40, total: 40, text: "40 / 40" });
  const oneWrong = Object.assign({}, allCorrect);
  const firstScored = mapped.find((q) => (q.points || 0) > 0);
  oneWrong[firstScored.title] = firstScored.options.find((o) => o !== firstScored.correctValue);
  assert.equal(ExamSubmit.computeLocalScore(mapped, oneWrong).count, 40 - firstScored.points);
  const review = ExamSubmit.buildFinalReview(mapped, allCorrect, "40 / 40");
  assert.equal(review.items.length, 29);
  assert.ok(review.items.every((it) => it.isCorrect), "all-correct answers are all marked correct");
  const reviewWrong = ExamSubmit.buildFinalReview(mapped, oneWrong, "38 / 40");
  const wrongItem = reviewWrong.items.find((it) => it.title === firstScored.title);
  assert.equal(wrongItem.isCorrect, false);
  assert.equal(wrongItem.userAnswer, oneWrong[firstScored.title]);
  assert.equal(wrongItem.correctValue, firstScored.correctValue);
  // A CHECKBOX answer compares order-insensitively, exactly like the score.
  const checkbox = mapped.find((q) => q.type === 3);
  const reversed = checkbox.correctValue.split(", ").reverse().join(", ");
  const r = ExamSubmit.buildFinalReview(mapped, Object.assign({}, allCorrect, { [checkbox.title]: reversed }), "40 / 40");
  assert.equal(r.items.find((it) => it.title === checkbox.title).isCorrect, true, "the same checkbox picks in another order are still correct");
});
