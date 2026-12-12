// learn-app/exam-submit.js — the web app's electronic-exam submission
// (2026-11-30): the SAME flow the Android app uses, NOT a Google Forms
// POST. The exam Forms require sign-in ("Limit to 1 response" is ON, and
// the user refuses to turn it off), so an anonymous formResponse POST is
// rejected by Google with 401 — and the old no-cors fetch could not even
// see the rejection, so the app showed a false "تم إرسال إجابتك".
//
// Instead the app fetches the questions WITH the answer key from the
// central Apps Script (the Android app's server), computes the score
// locally exactly like the Android app, and POSTs the answers to the
// same script — which appends the row to the Form's own linked response
// sheet. The Form itself is never submitted, so its sign-in setting is
// irrelevant. UMD: a classic <script> in the app (window.ExamSubmit)
// and a CommonJS module for the node tests.
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ExamSubmit = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  // The central Apps Script — the same deployment the Android app calls
  // daily (getQuestions / submitExam / getValidCodes / ...). Never edit
  // it; the app only calls its public actions.
  var LEARN_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbz5KnoKYSa1cJAtMg4jZ2n5Rh5zlX3e1zXJG17saKB_4lj8KZYblVh26sH0DntSqfOFZg/exec";

  function examViewformUrl(formId) {
    return "https://docs.google.com/forms/d/" + formId + "/viewform";
  }

  // Submissions must carry the /edit form URL, exactly like Android
  // (LearnCopticScreen mockItem examUrl). The script's submitExam
  // routing (FormApp.openByUrl / form_destination) behaves
  // differently for /viewform and final-exam rows did not land.
  function examEditUrl(formId) {
    return "https://docs.google.com/forms/d/" + formId + "/edit";
  }

  // Live questions from ?action=getQuestions: [{id, title, type,
  // choices, correctValue, points}] where type is TEXT / CHOICE /
  // CHECKBOX. Map them onto the app's render shape (type 0 = text,
  // 2 = multiple choice, 3 = checkbox), carrying the baked question's
  // image, required flag, link and validation over by title — the
  // script does not return those, and the baked exams.json does.
  // Questions of an unknown type are dropped, never rendered.
  function mapScriptQuestions(scriptQuestions, bakedQuestions) {
    var bakedByTitle = {};
    (bakedQuestions || []).forEach(function (q) {
      if (q && q.title) bakedByTitle[q.title] = q;
    });
    var out = [];
    (scriptQuestions || []).forEach(function (sq) {
      if (!sq || !sq.title) return;
      var type = null;
      if (sq.type === "TEXT") type = 0;
      else if (sq.type === "CHOICE") type = 2;
      else if (sq.type === "CHECKBOX") type = 3;
      else return;
      var baked = bakedByTitle[sq.title] || null;
      out.push({
        entryId: String(sq.id),
        title: sq.title,
        type: type,
        typeName: type === 0 ? "short text" : type === 2 ? "multiple choice" : "checkbox",
        options: Array.isArray(sq.choices) ? sq.choices.slice() : null,
        required: baked ? !!baked.required : true,
        imageId: baked ? (baked.imageId || null) : null,
        link: baked ? (baked.link || null) : null,
        validation: baked ? (baked.validation || null) : null,
        correctValue: sq.correctValue == null ? null : sq.correctValue,
        points: sq.points || 0,
      });
    });
    return out;
  }

  // The Android app's scoring, verbatim: sum the points of every
  // question whose trimmed answer equals its trimmed correct value.
  // A multi-value (checkbox) answer is the sorted ", "-join on both
  // sides, so the pick order never changes the grade.
  function normalizeAnswer(value) {
    var s = String(value == null ? "" : value).trim();
    if (s.indexOf(",") === -1) return s;
    return s.split(",").map(function (p) { return p.trim(); }).filter(function (p) { return p !== ""; }).sort().join(", ");
  }

  function computeLocalScore(questions, answersByTitle) {
    var count = 0;
    var total = 0;
    (questions || []).forEach(function (q) {
      var pts = q.points || 0;
      if (!(pts > 0)) return;
      total += pts;
      var ans = answersByTitle ? answersByTitle[q.title] : undefined;
      if (ans === undefined || ans === null) return;
      if (normalizeAnswer(ans) === normalizeAnswer(q.correctValue)) count += pts;
    });
    return { count: count, total: total, text: count + " / " + total };
  }

  // The submission the Android app sends — same field names, same
  // meanings. targetSheetUrl/targetSheetName are NOT sent for lesson
  // exams: the web app's lessons.json does not carry them, and the
  // script's method 1 (form_destination) finds the Form's linked sheet
  // from examUrl alone. For FINAL exams they ARE sent (Android's
  // mockItem carries them, and the script's radical override routes
  // finals by them). photoData is sent only for final exams (the
  // optional personal photo, raw base64 with no data-URL prefix —
  // Android reads the picked file as raw base64, and the script strips
  // a "," prefix if one is present).
  function buildExamSubmission(opts) {
    var sub = {
      action: "submitExam",
      submissionId: String(Date.now()) + "_" + opts.code,
      examUrl: opts.examUrl,
      email: opts.code,
      answers: JSON.stringify(opts.answers || []),
      localScore: opts.localScoreText || "N/A",
      level: opts.level || "",
    };
    if (opts.photoData) sub.photoData = opts.photoData;
    if (opts.targetSheetUrl) sub.targetSheetUrl = opts.targetSheetUrl;
    if (opts.targetSheetName) sub.targetSheetName = opts.targetSheetName;
    return sub;
  }

  // Final exams (الامتحان النهائي), Android's exact forms and routing:
  // the form URLs are the ones hardcoded in the Android app
  // (LearnCopticScreen.tsx openExam/mockItem), and the target sheets
  // are the ones the script's radical override forces for finals
  // (learn-coptic.gs handleSubmitExam): L1 final -> spreadsheet
  // 1V3N16W... tab Sheet1; L2 final -> the unified L2 sheet tab quiz4.
  // The bots' is.gd links (bAORp1 / KJUjDl) point at two OTHER Apps
  // Script pages (a code-check gateway that opens the form) — the app
  // does not need them: it has its own code gate and wizard.
  var FINAL_EXAMS = {
    "1": {
      formId: "1GMgQMa2vFvyQ50Z5fwTwAZUgjaN7vzuqQ4cMIkmAbe8",
      title: "الامتحان النهائي المستوى الأول",
      level: "1",
      targetSheetUrl: "https://docs.google.com/spreadsheets/d/1V3N16W3523NQUQnLUq-a7_YPr9L-7lkHJq_AUefATcI/edit",
      targetSheetName: "Sheet1",
    },
    "2": {
      formId: "1RBY4P8_uBF9wyIf_yB3z8z8-6xceI7kbBbNkgU7Chgo",
      title: "الامتحان النهائي المستوى الثاني",
      level: "2",
      targetSheetUrl: "https://docs.google.com/spreadsheets/d/1w9bJFNZjyDf6NHl5b20fEN3Gh72vA4ZoF48sdh6FYRk/edit",
      targetSheetName: "quiz4",
    },
  };

  // The final-exam 3-step wizard splits the form's own questions by
  // FIELD TYPE, exactly like the Android app (LearnCopticScreen.tsx
  // renderExamContent, same title rules): step 1 = code + password
  // only; step 2 = personal-info fields only; step 3 = the actual
  // exam questions only. The badge labels are Android's too:
  // code -> "التحقق", name/personal -> "بيانات", password -> "أمان",
  // anything else -> "ســــؤال".
  function classifyFinalQuestion(title) {
    var t = String(title || "");
    var lower = t.toLowerCase();
    if (t.indexOf("كود") !== -1 || lower.indexOf("code") !== -1) return "code";
    if (t.indexOf("سر") !== -1 || t.indexOf("باسورد") !== -1 || lower.indexOf("password") !== -1) return "password";
    if (t === "الاسم" || t.indexOf("الاسم ثلاثي") !== -1 || t.indexOf("اسم الطالب") !== -1 || t.indexOf("الاسم بالكامل") !== -1) return "personal";
    if (t.indexOf("محافظة") !== -1 || t.indexOf("دولة") !== -1 || t.indexOf("الدولة") !== -1 ||
      t.indexOf("سن") !== -1 || t.indexOf("عمر") !== -1 || t.indexOf("مستوى") !== -1 || t.indexOf("مستواك") !== -1 ||
      t.indexOf("رسالة") !== -1 || t.indexOf("دعم") !== -1 || t.indexOf("تشجيع") !== -1 ||
      lower.indexOf("email") !== -1 || t.indexOf("بريد") !== -1 || t.indexOf("عنوان البريد الإلكتروني") !== -1) return "personal";
    return "question";
  }

  function finalQuestionBadge(title) {
    var kind = classifyFinalQuestion(title);
    if (kind === "code") return "التحقق";
    if (kind === "password") return "أمان";
    if (kind === "personal") return "بيانات";
    return "ســــؤال";
  }

  function splitFinalExamQuestions(mappedQuestions) {
    var step1 = [], step2 = [], step3 = [];
    (mappedQuestions || []).forEach(function (q) {
      var kind = classifyFinalQuestion(q.title);
      if (kind === "code" || kind === "password") step1.push(q);
      else if (kind === "personal") step2.push(q);
      else step3.push(q);
    });
    return { step1: step1, step2: step2, step3: step3 };
  }

  // Step-1 verification, Android's handleUnlockFinalExam verbatim: the
  // code must be in the codes list AND the password in the passwords
  // list — checked INDEPENDENTLY (not as a pair), by exact string or by
  // numeric equality. No admin-000 bypass here: in Android the bypass
  // also requires isAdminMode, and the web app has no admin mode, so
  // the condition can never be true.
  function verifyFinalCredentials(creds, code, password) {
    var inputCode = String(code == null ? "" : code).trim();
    var inputPass = String(password == null ? "" : password).trim();
    if (!inputCode || !inputPass) return { ok: false, error: "يرجى إدخال الرقم الكودي وكلمة السر." };
    if (!creds || creds.error) return { ok: false, error: (creds && creds.error) || "" };
    var foundCode = false, foundPassword = false;
    (creds.codes || []).forEach(function (k) {
      var kStr = String(k).trim();
      if (kStr === inputCode) foundCode = true;
      var kNum = Number(kStr), inputNum = Number(inputCode);
      if (!isNaN(kNum) && !isNaN(inputNum) && kNum === inputNum) foundCode = true;
    });
    (creds.passwords || []).forEach(function (v) {
      var vStr = String(v).trim();
      if (vStr === inputPass) foundPassword = true;
      var vNum = Number(vStr), inputPassNum = Number(inputPass);
      if (!isNaN(vNum) && !isNaN(inputPassNum) && vNum === inputPassNum) foundPassword = true;
    });
    if (foundCode && foundPassword) return { ok: true, error: "" };
    if (!foundCode) return { ok: false, error: "الرقم الكودي غير مصرح له أو غير موجود." };
    return { ok: false, error: "كلمة السر غير صحيحة." };
  }

  function fetchFinalExamCredentials(fetchFn, level) {
    return fetchFn(LEARN_SCRIPT_URL + "?action=getFinalExamCredentials&level=" + encodeURIComponent(level))
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data || data.error || !Array.isArray(data.codes) || !Array.isArray(data.passwords)) throw new Error("no credentials");
        return data;
      });
  }

  // Certificate status for one code+level: {success, isEligible, name,
  // certificateUrl?, statusMessage?, missingLessons?}. The Android app
  // uses it for the certificate lookup; the web app uses it for the
  // final-exam GATE (the app has no on-device submitted list, so the
  // FINAL tab — the same source the certificate flow reads — is the
  // honest server-side check).
  function fetchCertStatus(fetchFn, code, level) {
    return fetchFn(LEARN_SCRIPT_URL + "?action=getCertificateFullStatus&code=" + encodeURIComponent(code) + "&level=" + encodeURIComponent(level))
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data || typeof data !== "object" || data.success === false) throw new Error("no cert status");
        return data;
      });
  }

  // The FINAL tab's missing-exam labels, verified live 2026-11-30 with
  // the test code 44502222: L1's final-exam entry is literally
  // "الامتحان النهائي"; L2's final exam is the 4th column pair
  // ("الرقم الكودي للامتحان الرابع") so its stripped label is
  // "للامتحان الرابع".
  var FINAL_EXAM_MISSING_LABEL = { "1": "الامتحان النهائي", "2": "للامتحان الرابع" };

  // The final-exam gate, from the certificate status. Android's gate is
  // "the last lesson exam is submitted" (local list); the web app's
  // equivalent is "no LESSON exam is missing" (server-side FINAL tab):
  // solved -> the certificate is ready, or the student is in the cert
  // sheet with the certificate still being extracted, or nothing at all
  // is missing (every exam including the final is recorded); open ->
  // the only missing exam is the final itself; locked -> some lesson
  // exam is still missing. The script's already_submitted dedup is the
  // backstop for any race between the check and the submit.
  function evaluateFinalGate(status, level) {
    if (!status || typeof status !== "object") return { state: "error", name: "", missing: [] };
    var name = status.name || "";
    if (status.certificateUrl) return { state: "solved", name: name, missing: [] };
    if (status.statusMessage) return { state: "solved", name: name, missing: [] };
    var missing = status.missingLessons || [];
    if (missing.length === 0) return { state: "solved", name: name, missing: [] };
    var finalLabel = FINAL_EXAM_MISSING_LABEL[String(level)] || "";
    var lessonMissing = missing.filter(function (m) { return m !== finalLabel; });
    if (lessonMissing.length > 0) return { state: "locked", name: name, missing: lessonMissing };
    return { state: "open", name: name, missing: [] };
  }

  // The model-answer review (Android's "تصفح الإجابة النموذجية"): every
  // scored question with the correct value, the student's answer, and
  // whether they match. Checkbox answers compare order-insensitively
  // (normalizeAnswer sorts both sides), exactly like the score.
  function buildFinalReview(questions, answersByTitle, scoreText) {
    var items = [];
    (questions || []).forEach(function (q) {
      if (!((q.points || 0) > 0)) return;
      var ans = answersByTitle ? answersByTitle[q.title] : undefined;
      var user = ans === undefined || ans === null ? "" : String(ans);
      var correct = q.correctValue == null ? "" : String(q.correctValue);
      items.push({
        title: q.title,
        type: q.type,
        choices: Array.isArray(q.options) ? q.options.slice() : null,
        correctValue: correct,
        points: q.points || 0,
        userAnswer: user,
        isCorrect: user !== "" && normalizeAnswer(user) === normalizeAnswer(correct),
      });
    });
    return { scoreText: scoreText || "", items: items };
  }

  // Map the script's submit reply to what the app shows. The success
  // screen appears ONLY on {success:true}; a repeat submissionId is
  // also success (the row is already there).
  function examSubmitOutcome(data) {
    if (!data || typeof data !== "object") return { kind: "error", message: "" };
    if (data.success) return { kind: "success", message: "", score: data.score || "", recordedIn: data.recordedIn || "", method: data.method || "" };
    if (data.already_submitted) return { kind: "already", message: data.error || "لقد قمت بحل هذا الامتحان مسبقاً" };
    return { kind: "error", message: data.error || "" };
  }

  // Live questions for one form. fetchFn is injected so the tests can
  // mock it; the app passes the global fetch.
  function fetchExamQuestions(fetchFn, formId) {
    return fetchFn(LEARN_SCRIPT_URL + "?action=getQuestions&url=" + encodeURIComponent(examViewformUrl(formId)))
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data || data.error || !Array.isArray(data.questions) || !data.questions.length) throw new Error("no questions");
        return data.questions;
      });
  }

  // Submit one solved exam. text/plain (a simple request, no
  // preflight — Apps Script does not answer OPTIONS) and doPost parses
  // the raw body as JSON regardless of content type. Resolves to the
  // outcome object; rejects only on a transport failure.
  function postExamSubmission(fetchFn, submission) {
    return fetchFn(LEARN_SCRIPT_URL + "?action=submitExam", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(submission),
    }).then(function (r) { return r.json(); }).then(function (data) { return examSubmitOutcome(data); });
  }

  return {
    LEARN_SCRIPT_URL: LEARN_SCRIPT_URL,
    examViewformUrl: examViewformUrl,
    examEditUrl: examEditUrl,
    mapScriptQuestions: mapScriptQuestions,
    computeLocalScore: computeLocalScore,
    buildExamSubmission: buildExamSubmission,
    examSubmitOutcome: examSubmitOutcome,
    fetchExamQuestions: fetchExamQuestions,
    postExamSubmission: postExamSubmission,
    FINAL_EXAMS: FINAL_EXAMS,
    classifyFinalQuestion: classifyFinalQuestion,
    finalQuestionBadge: finalQuestionBadge,
    splitFinalExamQuestions: splitFinalExamQuestions,
    verifyFinalCredentials: verifyFinalCredentials,
    fetchFinalExamCredentials: fetchFinalExamCredentials,
    fetchCertStatus: fetchCertStatus,
    FINAL_EXAM_MISSING_LABEL: FINAL_EXAM_MISSING_LABEL,
    evaluateFinalGate: evaluateFinalGate,
    buildFinalReview: buildFinalReview,
  };
});
