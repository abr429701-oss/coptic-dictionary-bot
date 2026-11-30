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
  // meanings. targetSheetUrl/targetSheetName are NOT sent: the web
  // app's lessons.json does not carry them, and the script's method 1
  // (form_destination) finds the Form's linked sheet from examUrl
  // alone. No photoData: the web app has no photo step.
  function buildExamSubmission(opts) {
    return {
      action: "submitExam",
      submissionId: String(Date.now()) + "_" + opts.code,
      examUrl: opts.examUrl,
      email: opts.code,
      answers: JSON.stringify(opts.answers || []),
      localScore: opts.localScoreText || "N/A",
      level: opts.level || "",
    };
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
    mapScriptQuestions: mapScriptQuestions,
    computeLocalScore: computeLocalScore,
    buildExamSubmission: buildExamSubmission,
    examSubmitOutcome: examSubmitOutcome,
    fetchExamQuestions: fetchExamQuestions,
    postExamSubmission: postExamSubmission,
  };
});
