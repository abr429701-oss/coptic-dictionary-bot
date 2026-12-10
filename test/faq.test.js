import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { UserStore } from "../src/index.js";
import { FAQ_ANSWERS, FAQ_CERT_LEVEL_TEXT, FAQ_LEARN_LEVEL_TEXT, DONATE_TEXT, normalizeFaqText, matchFaq, extractFaqName } from "../src/faq.js";

// FAQ direct entry (Telegram only, 4 Dec 2026, user order): a student's
// question takes him DIRECTLY into the thing — the matcher returns the
// intent (+ the extracted name for the name intent) and the caller in
// src/index.js enters the flow. No «اكتب الأمر» in any FAQ response.

const A8 = FAQ_ANSWERS.translatePhrase;

// Intent ids — direct entry: the matcher returns the intent, the caller
// in src/index.js enters the flow (no pointer text is ever sent).
const I_GETCODE = "getcode";
const I_LEARNING = "learning";
const I_BOTINFO = "botinfo";
const I_DOWNLOAD = "download";
const I_CERT = "certificate";
const I_KEYBOARD = "keyboard";
const I_NAME = "name";
const I_ORALQUIZ = "oralQuiz";
const I_ELECTRONICEXAM = "electronicExam";
const I_CODEERROR = "codeError";

const answerOf = (text) => matchFaq(text)?.answer ?? null;
const idOf = (text) => matchFaq(text)?.id ?? null;

test("FAQ direct entry: A8 and the code-error reply are the text answers; level choices carry no pointer", () => {
  assert.equal(A8, "الخاصية دي غير متاحة");
  // Code error in the exam (user 4 Dec ~07:09, Telegram link ~07:15):
  // his exact words, then the link VERBATIM on the next line. Telegram
  // gets https://telegram.me/Abraam55 — the facebook.com/ebram55 link
  // is MESSENGER ONLY and the wa.me link WHATSAPP ONLY; neither may
  // ever appear in this bot.
  assert.equal(
    FAQ_ANSWERS.codeError,
    "تواصل مع المسؤول لحل مشكلتك\nhttps://telegram.me/Abraam55",
  );
  assert.ok(FAQ_ANSWERS.codeError.includes("https://telegram.me/Abraam55"), "Telegram code-error reply carries the Telegram link");
  assert.ok(!FAQ_ANSWERS.codeError.includes("facebook.com"), "no Messenger link in the Telegram reply");
  assert.ok(!FAQ_ANSWERS.codeError.includes("wa.me"), "no WhatsApp link in the Telegram reply");
  assert.equal(
    FAQ_CERT_LEVEL_TEXT,
    "اختار المستوى للشهادة:\n1 — المستوى الأول\n2 — المستوى الثاني",
  );
  assert.equal(
    FAQ_LEARN_LEVEL_TEXT,
    "اختار المستوى:\n1 — المستوى الأول\n2 — المستوى الثاني",
  );
  // No pressing anywhere (user 4 Dec ~06:02), and no «اكتب الأمر» in any
  // FAQ text anymore (direct entry, 4 Dec ~06:27).
  for (const text of [A8, FAQ_CERT_LEVEL_TEXT, FAQ_LEARN_LEVEL_TEXT]) {
    assert.ok(!text.includes("اضغط"), `no FAQ text may say «اضغط»: ${text}`);
    assert.ok(!text.includes("اكتب الأمر"), `no FAQ text may say «اكتب الأمر»: ${text}`);
  }
  for (const answer of Object.values(FAQ_ANSWERS)) {
    assert.ok(!answer.includes("اضغط"), `no FAQ answer may say «اضغط»: ${answer}`);
    assert.ok(!answer.includes("اكتب الأمر"), `no FAQ answer may say «اكتب الأمر»: ${answer}`);
  }
});

test("normalization folds hamza/alef, ة/ى/ؤ/ئ and strips diacritics, tatweel, punctuation", () => {
  assert.equal(normalizeFaqText("إزَاي أخد الشهَادة؟"), "ازاي اخد الشهاده");
  assert.equal(normalizeFaqText("لوحة المفاتيح"), "لوحه المفاتيح");
  assert.equal(normalizeFaqText("مسطرة المسافات"), "مسطره المسافات");
  assert.equal(normalizeFaqText("المستوى الأول"), "المستوي الاول");
  assert.equal(normalizeFaqText("مُؤْمِن، رَئِيس!"), "مومن رييس");
  assert.equal(normalizeFaqText("GET CODE"), "get code");
  assert.equal(normalizeFaqText("  عايز   الرقم   الكودي  "), "عايز الرقم الكودي");
});

test("normalization folds Latin accents and case, so accented and unaccented forms match", () => {
  assert.equal(normalizeFaqText("télécharger"), "telecharger");
  assert.equal(normalizeFaqText("TÉLÉCHARGER"), "telecharger");
  assert.equal(normalizeFaqText("où est mon code"), "ou est mon code");
  assert.equal(normalizeFaqText("j'ai oublié mon code"), "j ai oublie mon code");
  assert.equal(normalizeFaqText("ich möchte Koptisch lernen"), "ich mochte koptisch lernen");
  assert.equal(normalizeFaqText("Straße"), "strasse");
  assert.equal(normalizeFaqText("französisch"), "franzosisch");
  assert.equal(normalizeFaqText("leçon"), "lecon");
  assert.equal(normalizeFaqText("cœur"), "coeur");
});

test("get-code: canonical, fuzzy and paraphrased asks enter the get-code flow", () => {
  assert.equal(idOf("عايز الرقم الكودي"), "getcode");
  assert.equal(idOf("ازاي اجيب الرقم الكودي؟"), "getcode");
  assert.equal(idOf("إزاى أجيب الرقم الكودى"), "getcode");
  // «الرقم الكودي غلط» is an ERROR report, not a code ask — it moved
  // to the code-error intent (user 4 Dec ~07:09).
  assert.equal(idOf("الرقم الكودي غلط"), "codeError");
  assert.equal(idOf("الكود بتاعي ضاع"), "getcode");
  assert.equal(idOf("عايز الكود"), "getcode");
  assert.equal(idOf("how do I get code"), "getcode");
  assert.equal(idOf("فين الرقم الكودي"), "getcode");
  assert.equal(idOf("ينفع اطلع الرقم الكودي"), "getcode");
});

test("learning: wanting to learn or asking pronunciation rules enter the learning flow", () => {
  assert.equal(idOf("عايز اتعلم قبطي"), "learning");
  assert.equal(idOf("ازاي اتعلم"), "learning");
  assert.equal(idOf("عايز اتعلم النطق"), "learning");
  assert.equal(idOf("ايه هي الدروس"), "learning");
  assert.equal(idOf("فين الدروس"), "learning");
  assert.equal(idOf("ايه المستويات"), "learning");
  assert.equal(idOf("قواعد النطق ايه"), "learning");
  assert.equal(idOf("قواعد نطق الحروف"), "learning");
  assert.equal(idOf("ازاي انطق حرف الالف"), "learning");
  assert.equal(idOf("عايز اتعلم القراءة"), "learning");
  assert.equal(idOf("عايز الدرس الاول"), "learning");
  assert.equal(idOf("عايز ادخل الدرس"), "learning");
});

test("pronounceAny: asking to pronounce ANY word (no word named) gets the exact reply", () => {
  const ANSWER = "نعم، قم بكتابة أي كلمة للبحث";
  assert.equal(FAQ_ANSWERS.pronounceAny, ANSWER);
  for (const text of [
    "قبطي انطقلي اي كلمه",
    "انطقلي اي كلمه",
    "انطق لي أي كلمة",
    "ممكن تنطقلي اي كلمة",
    "عايز انطق اي كلمه",
    "pronounce any word",
    "say any word",
    "sprich irgendein Wort",
    "irgendein Wort",
    "prononce n'importe quel mot",
    "n'importe quel mot",
  ]) {
    assert.deepEqual(matchFaq(text), { id: "pronounceAny", answer: ANSWER }, text);
  }
  // Typo / missing-space second chance (squeezed, spaceless).
  assert.deepEqual(matchFaq("انطقلي اي كلممه"), { id: "pronounceAny", answer: ANSWER });
  assert.deepEqual(matchFaq("انطقليايكلمه"), { id: "pronounceAny", answer: ANSWER });
  // A named word stays a dictionary search — never pronounceAny:
  // «ايه» is not «اي», and an extra content word blocks the match.
  assert.equal(matchFaq("ايه نطق كلمه سلام"), null);
  assert.equal(matchFaq("انطقلي اي كلمه سلام"), null);
  assert.equal(matchFaq("نطق اي كلمه سلام"), null);
  assert.equal(matchFaq("pronounce any word salam"), null);
  // Guardrails: pronunciation rules stay learning, a named Coptic
  // word stays a dictionary search.
  assert.equal(idOf("ازاي انطق حرف الالف"), "learning");
  assert.equal(matchFaq("ايه نطق كلمه ⲁⲃⲃⲁ"), null);
});

test("donate: the task-list phrases (AR + EN) get the exact donate reply", () => {
  // The canonical text: verbatim as the user wrote it (10 Dec 2026,
  // reply shortened by his order the same day; link moved to the
  // standalone donations page by his order the same day) — two lines
  // only, one message: a short line + the standalone donations page
  // link. No payment details in the bot's own text at all.
  assert.equal(FAQ_ANSWERS.donate, DONATE_TEXT);
  assert.equal(
    DONATE_TEXT,
    "يمكنك التبرع للقاموس القبطي الناطق عن طريق:\nhttps://copticdictionry.neocities.org/donate",
    "the donate reply is exactly the two-line text, byte-for-byte",
  );
  // 88 = 43-char first line + newline + 44-char Neocities URL (the
  // old Pages URL was 61 chars, not 62 — hence 88, not 87).
  assert.equal([...DONATE_TEXT].length, 88, "the donate reply is 88 characters, one message");
  assert.ok(DONATE_TEXT.includes("https://copticdictionry.neocities.org/donate"), "the donate reply links the Neocities donations page");
  assert.ok(!DONATE_TEXT.includes("abr429701-oss.github.io"), "the donate reply no longer links the GitHub Pages copy");
  for (const forbidden of [
    "ipn.eg", "ko-fi", "Grey", "CLJU", "213669706217", "69450916",
    "101019644", "InstaPay", "إنستاباي", "PayPal", "بنك", "حساب",
  ]) assert.ok(!DONATE_TEXT.includes(forbidden), `no payment details in the donate reply: ${forbidden}`);
  assert.ok(!DONATE_TEXT.includes("اضغط"), "no pressing in the donate reply");
  assert.ok(!DONATE_TEXT.includes("اكتب الأمر"), "no pointer text in the donate reply");
  // Every phrase from the task list (Arabic + English).
  for (const text of [
    "تبرع", "التبرع", "عايز اتبرع", "عايزة اتبرع", "ادعم القاموس",
    "التبرع", "ازاي اتبرع", "عايز ادعم القاموس", "ساهم في القاموس",
    "donate", "how can I donate", "i want to donate",
    "support the dictionary",
  ]) {
    assert.deepEqual(matchFaq(text), { id: "donate", answer: DONATE_TEXT }, text);
  }
  // The two newly mentioned phrases (10 Dec 2026): «أنا» in front of
  // the want-to-donate ask still triggers the donate intent.
  for (const text of ["أنا عايز أتبرع", "أنا عايزة أتبرع"]) {
    assert.deepEqual(matchFaq(text), { id: "donate", answer: DONATE_TEXT }, text);
  }
  // Close variants: other verb forms, question mark, typos / missing spaces.
  for (const text of [
    "عاوز اتبرع", "عايزه اتبرع", "كيف اتبرع", "عايز ادعم",
    "ازاي ادعم القاموس", "تبرع؟", "donate?",
    "How do I donate", "I would like to donate",
    "i want to support the dictionary",
    "how can i support the dictionary",
  ]) assert.equal(idOf(text), "donate", text);
  assert.equal(idOf("عايز اتببرع"), "donate");
  assert.equal(idOf("عايزاتبرع"), "donate");
  // Guardrails: a named dictionary word search never triggers donate —
  // a bare word, a different word holding «تبرع» as a substring
  // («متبرع»), a bare «دعم», and a meaning question about donating
  // («معني تبرع») all stay dictionary searches.
  assert.equal(matchFaq("سلام"), null);
  assert.equal(matchFaq("متبرع"), null);
  assert.equal(matchFaq("دعم"), null);
  assert.equal(matchFaq("تبرعات"), null);
  assert.equal(idOf("معني تبرع"), "meaningWord");
  assert.equal(idOf("يعني ايه تبرع"), "meaningWord");
  assert.equal(idOf("معني دعم"), "meaningWord");
  // «i need support» (no dictionary word) is a help ask, not a donation.
  assert.equal(matchFaq("i need support"), null);
  // The slash rule is untouched: a bare command name stays a search.
  assert.equal(matchFaq("start"), null);
});

test("oral quiz: wanting the oral quiz enters the learning level choice", () => {
  for (const text of [
    "عايز احل الشفوي", "عايز الشفوي", "حل الشفوي", "عايز اختبار الشفوي",
    "عايز أمتحن شفوي", "عاوز الشفوي", "بدي امتحن شفوي",
    "عايز امتحان شفوي", "الامتحان الشفوي",
  ]) assert.equal(idOf(text), "oralQuiz", text);
  for (const text of [
    "I want to take the oral quiz", "oral quiz", "I want the oral exam",
    "I want to take the oral exam",
  ]) assert.equal(idOf(text), "oralQuiz", text);
  for (const text of [
    "ich möchte die mündliche Prüfung machen", "mündliche Prüfung",
    "ich will die mündliche Prüfung machen",
  ]) assert.equal(idOf(text), "oralQuiz", text);
  for (const text of [
    "je veux passer l'examen oral", "examen oral",
  ]) assert.equal(idOf(text), "oralQuiz", text);
  // «عايز أمتحن شفوي» is the ORAL quiz, not the electronic exam.
  assert.equal(idOf("عايز أمتحن شفوي"), "oralQuiz");
  assert.notEqual(idOf("عايز أمتحن شفوي"), "electronicExam");
  // Typos and missing spaces still land on the oral quiz.
  assert.equal(idOf("عايزالشفوي"), "oralQuiz");
  assert.equal(idOf("عايز الشفووي"), "oralQuiz");
});

test("electronic exam: wanting the (electronic) exam enters the learning level choice", () => {
  for (const text of [
    "عايز الامتحان الإلكتروني", "عايز امتحن", "عايز الامتحان",
    "عايز أمتحن", "الامتحان الإلكتروني", "عاوز امتحن",
    "بدي امتحن", "محتاج امتحن", "عايز احل الامتحان",
    "عايز ادخل الامتحان",
  ]) assert.equal(idOf(text), "electronicExam", text);
  for (const text of [
    "I want to take the exam", "electronic exam", "I want the online exam",
    "I want to take the online exam", "the electronic exam",
  ]) assert.equal(idOf(text), "electronicExam", text);
  for (const text of [
    "ich möchte die Prüfung machen", "elektronische Prüfung",
    "ich will die Prüfung machen",
  ]) assert.equal(idOf(text), "electronicExam", text);
  for (const text of [
    "je veux passer l'examen", "examen électronique",
    "je veux passer l'examen électronique",
  ]) assert.equal(idOf(text), "electronicExam", text);
  // A missing space still lands on the electronic exam.
  assert.equal(idOf("عايزامتحن"), "electronicExam");
});

test("final exam: «الامتحان النهائي» never enters the learning entry", () => {
  for (const text of [
    "الامتحان النهائي", "عايز الامتحان النهائي",
    "عايز امتحن الامتحان النهائي", "final exam",
    "I want to take the final exam", "the final exam",
  ]) {
    assert.equal(matchFaq(text), null, `final exam must stay unmatched: ${text}`);
    assert.notEqual(idOf(text), "electronicExam");
    assert.notEqual(idOf(text), "oralQuiz");
  }
});

test("no-match: a bare exam/oral/code word alone stays a dictionary search", () => {
  for (const word of ["امتحان", "الشفوي", "شفوي", "الكود", "exam", "oral"]) {
    assert.equal(matchFaq(word), null, `bare word must not match: ${word}`);
  }
});

test("code error in the exam: error word + code word → the admin-contact reply", () => {
  for (const text of [
    "بكتب الرقم الكودي في الامتحان وبيقولي خطأ",
    "الرقم الكودي خطأ", "الكود غلط في الامتحان", "بيقولي الكود غلط",
    "كتبت الكود وطلع خطأ", "الامتحان مش قابل الكود", "الكود مرفوض",
    "الكود مش شغال في الامتحان", "الرقم الكودي غلط",
  ]) assert.equal(idOf(text), "codeError", text);
  for (const text of [
    "I enter the code in the exam and it says error", "the code is wrong",
    "my code doesn't work in the exam", "invalid code", "my code is wrong",
  ]) assert.equal(idOf(text), "codeError", text);
  for (const text of [
    "ich gebe den Code in der Prüfung ein und es sagt Fehler",
    "der Code ist falsch", "der Code funktioniert nicht in der Prüfung",
    "mein Code ist falsch",
  ]) assert.equal(idOf(text), "codeError", text);
  for (const text of [
    "j'entre le code dans l'examen et ça dit erreur",
    "le code est incorrect", "le code ne fonctionne pas dans l'examen",
  ]) assert.equal(idOf(text), "codeError", text);
  // A typo'd code word still lands on the error intent.
  assert.equal(idOf("الكوود غلط"), "codeError");
  // The reply rides on the result: his exact words + the Telegram link.
  assert.deepEqual(matchFaq("الكود غلط في الامتحان"), {
    id: "codeError",
    answer: "تواصل مع المسؤول لحل مشكلتك\nhttps://telegram.me/Abraam55",
  });
});

test("code error does NOT swallow get-code: no error word → get-code", () => {
  for (const text of [
    "عايز الرقم الكودي", "الكود ضاع مني", "نسيت الكود",
    "الكود مش شغال", "الكود بتاعي ضاع", "عايز الكود",
    "the code doesn't work", "der Code funktioniert nicht",
    "mon code est faux", "where is my code", "I forgot my code",
  ]) assert.equal(idOf(text), "getcode", text);
  assert.equal(matchFaq("الكود"), null);
});

test("bot-info: bot-or-person, what it does and its name open the main menu", () => {
  assert.equal(idOf("ده بوت ولا شخص؟"), "botinfo");
  assert.equal(idOf("انت بوت ولا شخص"), "botinfo");
  assert.equal(idOf("انت ممكن تساعدني في ايه"), "botinfo");
  assert.equal(idOf("وظائف البوت؟"), "botinfo");
  assert.equal(idOf("أنت اسمك إيه"), "botinfo");
  assert.equal(idOf("البوت بيعمل ايه"), "botinfo");
  assert.equal(idOf("بتعمل ايه"), "botinfo");
  assert.equal(idOf("انت بوت"), "botinfo");
  assert.equal(idOf("ايه اللي تقدر تعمله"), "botinfo");
});

test("download: asking for the app sends the download content", () => {
  assert.equal(idOf("عايز احمل البرنامج"), "download");
  assert.equal(idOf("ازاي انزل التطبيق"), "download");
  assert.equal(idOf("عايز تحميل التطبيق"), "download");
  assert.equal(idOf("فين لينك التحميل"), "download");
  assert.equal(idOf("ازاي احمل"), "download");
  assert.equal(idOf("عايز اثبت التطبيق"), "download");
  assert.equal(idOf("عايز انزل الابلكيشن"), "download");
});

test("certificate: asking for the certificate opens the level choice", () => {
  assert.equal(idOf("ازاي اخد الشهاده"), "certificate");
  assert.equal(idOf("عايز الشهاده"), "certificate");
  assert.equal(idOf("عايز اطلع الشهاده"), "certificate");
  assert.equal(idOf("الشهاده بتطلع امتي"), "certificate");
  assert.equal(idOf("شهاده الكورس ازاي"), "certificate");
  assert.equal(idOf("عايز شهاده المستوي الاول"), "certificate");
});

test("keyboard: asking for the Coptic keyboard opens the keyboard", () => {
  assert.equal(idOf("عايز الكيبورد القبطي"), "keyboard");
  assert.equal(idOf("فين الكيبورد"), "keyboard");
  assert.equal(idOf("عايز كيبورد قبطي"), "keyboard");
  assert.equal(idOf("لوحة المفاتيح فين"), "keyboard");
  assert.equal(idOf("مسطرة المسافات فين"), "keyboard");
  assert.equal(idOf("ازاي افتح الكيبورد"), "keyboard");
});

test("name writing: اكتب + name + بالقبطي gives the name in Coptic", () => {
  assert.equal(idOf("اكتب اسمي بالقبطي"), "name");
  assert.equal(idOf("عايز اكتب اسمي بالقبطي"), "name");
  assert.equal(idOf("اكتب اسم امي بالقبطي"), "name");
  assert.equal(idOf("ازاي اكتب اسمي بالحروف القبطيه"), "name");
  assert.equal(idOf("اكتبلي اسمي بالقبطي"), "name");
});

test("translate a phrase (2+ content words) is not available", () => {
  assert.equal(answerOf("ترجم السلام عليكم"), A8);
  assert.equal(answerOf("ترجم صباح الخير"), A8);
  assert.equal(answerOf("ترجم hello world"), A8);
  assert.equal(answerOf("ترجم الجمله دي من العربي للقبطي"), A8);
  assert.equal(answerOf("ترجم من العربي للقبطي"), A8);
  assert.equal(answerOf("ترجم"), A8);
  assert.equal(answerOf("ترجمي الجمله دي"), A8);
  assert.equal(answerOf("عايز اترجم جمله طويله"), A8);
  assert.equal(answerOf("ترجم العبارة دي كذا كذا"), A8);
  assert.equal(answerOf("ممكن تترجم لي الكلمات دي نجار رب مصباح"), A8);
});

test("translate exactly one word is the dictionary: the word itself is searched", () => {
  assert.deepEqual(matchFaq("ترجم سلام"), { id: "translateOneWord", word: "سلام" });
  assert.deepEqual(matchFaq("ترجم hello"), { id: "translateOneWord", word: "hello" });
  assert.deepEqual(matchFaq("ترجم كلمه سلام"), { id: "translateOneWord", word: "سلام" });
  assert.deepEqual(matchFaq("ترجم السلام"), { id: "translateOneWord", word: "السلام" });
});

test("translate-as-topic still goes to learning, not to the closed feature", () => {
  assert.equal(idOf("عايز اتعلم الترجمه"), "learning");
});

test("phrase expansion: more student phrasings hit the same intents", () => {
  // Get-code: loss / forgetting / a broken code / asking for it.
  assert.equal(idOf("الكود ضاع مني"), "getcode");
  assert.equal(idOf("نسيت الكود"), "getcode");
  assert.equal(idOf("الكود مش شغال"), "getcode");
  // «بيقولي الكود غلط» is an ERROR report, not a code ask — it moved
  // to the code-error intent (user 4 Dec ~07:09).
  assert.equal(idOf("بيقولي الكود غلط"), "codeError");
  assert.equal(idOf("عايز رقمي الكودي"), "getcode");
  assert.equal(idOf("عايز استلم الكود"), "getcode");
  // Learning: starting, being taught, wanting the lessons.
  assert.equal(idOf("ازاي ابدأ"), "learning");
  assert.equal(idOf("منين ابدأ"), "learning");
  assert.equal(idOf("علمني قبطي"), "learning");
  assert.equal(idOf("نفسي اتعلم قبطي"), "learning");
  assert.equal(idOf("عايز الدروس"), "learning");
  // Bot-info: person-or-bot, what it can do, its job.
  assert.equal(idOf("انت بوت ولا بني آدم"), "botinfo");
  assert.equal(idOf("ممكن تعمل ايه"), "botinfo");
  assert.equal(idOf("وظيفتك ايه"), "botinfo");
  // Download: failing to download, asking for the link.
  assert.equal(idOf("التطبيق مش بينزل"), "download");
  assert.equal(idOf("البرنامج مش راضي ينزل"), "download");
  assert.equal(idOf("عايز لينك التحميل"), "download");
  // Certificate: when it comes out, finished and want it.
  assert.equal(idOf("الشهادة بتطلع امتى"), "certificate");
  assert.equal(idOf("خلصت وعايز الشهادة"), "certificate");
  assert.equal(idOf("عايز شهادة المستوى الاول"), "certificate");
  // Keyboard: writing in Coptic (no name word) is the keyboard.
  assert.equal(idOf("عايز اكتب بالقبطي"), "keyboard");
  assert.equal(idOf("ازاي اكتب قبطي"), "keyboard");
  // Name: a possessive name + بالقبطي needs no «اكتب».
  assert.equal(idOf("عايز اسمي بالقبطي"), "name");
  assert.equal(idOf("اسمي بالقبطي ايه"), "name");
  assert.equal(idOf("ترجم اسمي"), "name");
});

test("phrase expansion: translate/meaning edge phrasings", () => {
  // A bare noun request names no word: «عايز ترجمة» is A8, not a
  // search for «عايز».
  assert.equal(answerOf("عايز ترجمة"), A8);
  assert.equal(answerOf("ترجم الفقرة دي"), A8);
  assert.equal(answerOf("ترجملي الكلام ده"), A8);
  assert.equal(answerOf("ترجم الجملة دي"), A8);
  // «ترجمه كلمه سلام» still searches the one word.
  assert.deepEqual(matchFaq("ترجمه كلمه سلام"), { id: "translateOneWord", word: "سلام" });
  // «يعني» meaning phrasings extract the word.
  assert.deepEqual(matchFaq("يعني ايه كلمة نعمة"), { id: "meaningWord", word: "نعمه" });
  assert.deepEqual(matchFaq("ايه معنى عقد"), { id: "meaningWord", word: "عقد" });
  assert.deepEqual(matchFaq("عايز اعرف نعمة يعني ايه"), { id: "meaningWord", word: "نعمه" });
  // A name word keeps «اكتب اسمي بالقبطي» a name ask, not keyboard.
  assert.equal(idOf("عايز اكتب اسمي بالقبطي"), "name");
});

test("no-match: bare single words that could be dictionary lookups pass through", () => {
  for (const word of [
    "ⲁⲃⲏⲧ", "سلام", "تعلم", "اتعلم", "دروس", "كود", "شهاده",
    "كيبورد", "نطق", "بوت", "درس", "مستوي", "hello", "water",
    "امتحان", "الشفوي",
  ]) {
    assert.equal(matchFaq(word), null, `bare word must not match: ${word}`);
  }
  // "ترجم" alone is the one exception: a request with 0 content words → A8.
  assert.equal(answerOf("ترجم"), A8);
});

test("no-match: commands and reply-keyboard button taps pass through unchanged", () => {
  for (const text of [
    "/start", "/getcode", "/learnhere", "/copticname", "/links", "/keyboard",
    "⌨️ الكيبورد القبطي", "📞 تواصل مع الإدارة", "🎲 كلمة عشوائية",
    "🔙 رجوع", "🏠 الرئيسية", "⏮ السابق", "التالي ⏭",
  ]) {
    assert.equal(matchFaq(text), null, `command/tap must not match: ${text}`);
  }
});

test("no-match: dictionary questions about a word stay dictionary lookups", () => {
  // «معني X» now extracts X and searches it (meaningWord, no pointer
  // answer) — the lookup still goes to the dictionary, never to an FAQ
  // pointer. «يعني ايه تعلم» is the exception since 9 Dec 2026: a
  // meaning question about a FEATURE word is an intent ask, so it
  // enters learning (asserted in the «يعني ايه X» test above).
  assert.deepEqual(matchFaq("معني درس"), { id: "meaningWord", word: "درس" });
  assert.deepEqual(matchFaq("معني كيبورد"), { id: "meaningWord", word: "كيبورد" });
  assert.deepEqual(matchFaq("معني شهاده"), { id: "meaningWord", word: "شهاده" });
  assert.equal(matchFaq("ايه نطق كلمه ⲁⲃⲃⲁ"), null);
  assert.equal(matchFaq("يعني ايه بوت"), null);
  assert.equal(matchFaq("البوت مش شغال"), null);
});

test("meaning of a word: «معنى كلمة X» searches X itself", () => {
  assert.deepEqual(matchFaq("عايز اعرف معنى كلمة نعمة"), { id: "meaningWord", word: "نعمه" });
  assert.deepEqual(matchFaq("ما معنى عقد باللغة القبطية"), { id: "meaningWord", word: "عقد" });
  assert.deepEqual(matchFaq("معنى كلمة اهلوج"), { id: "meaningWord", word: "اهلوج" });
  assert.deepEqual(matchFaq("عايز أعرف كلمة صيق باللغه القبطية"), { id: "meaningWord", word: "صيق" });
  assert.deepEqual(matchFaq("معنى كلمة سلام"), { id: "meaningWord", word: "سلام" });
});

test("meaning extraction fires only on the framing pattern, with exactly one word left", () => {
  // No word after the framing → null (bare «معنى» behaves as before).
  assert.equal(matchFaq("معنى"), null);
  assert.equal(matchFaq("معنى كلمة"), null);
  // No framing at all → a bare word is still just a lookup.
  assert.equal(matchFaq("نعمة"), null);
  // Two content words after the framing → no extraction (intents win).
  assert.equal(idOf("عايز اعرف معنى الرقم الكودي"), "getcode");
  assert.equal(idOf("عايز اعرف معنى الرقم الكودي"), "getcode");
  // «اعرف» without «كلمه» is not the framing: get-code still wins.
  assert.equal(idOf("عايز اعرف الكود"), "getcode");
});

test("explain-the-bot and «يعني ايه X» meaning extraction (9 Dec 2026)", () => {
  // Fix 1 — «اشرح البوت» asks → the main menu (botinfo).
  for (const text of [
    "اشرح البوت دا", "اشرح البوت ده", "اشرح البوت", "اشرحلي البوت",
    "اشرح لي البوت", "شرح البوت", "عايز شرح البوت", "اشرحلي البوت ده",
    "البوت ده ايه", "ايه البوت ده", "عايز شرح للبوت",
    "explain this bot", "explain the bot", "what is this bot",
  ]) assert.equal(idOf(text), "botinfo", text);
  // Fix 2 — «يعني ايه X» / «X يعني ايه» extract X and search it.
  assert.deepEqual(matchFaq("يعني ايه مريم"), { id: "meaningWord", word: "مريم" });
  assert.deepEqual(matchFaq("مريم يعني ايه"), { id: "meaningWord", word: "مريم" });
  assert.deepEqual(matchFaq("يعني ايه سلام"), { id: "meaningWord", word: "سلام" });
  // …unless X is a feature word: the intent wins, not the dictionary.
  assert.equal(idOf("يعني ايه الكود"), "getcode");
  assert.equal(idOf("يعني ايه تعلم"), "learning");
  assert.equal(idOf("يعني ايه الشهاده"), "certificate");
  assert.equal(idOf("يعني ايه البوت"), "botinfo");
  assert.equal(idOf("ايه معنى الكود"), "getcode");
  // Negatives: no content word → null; «ترجم» is a feature word, not
  // a meaning word; «اشرحلي كلمة سلام» has no بوت token → not botinfo.
  assert.equal(matchFaq("يعني ايه"), null);
  assert.notEqual(idOf("يعني ايه ترجم"), "meaningWord");
  assert.equal(idOf("يعني ايه ترجم"), null);
  assert.notEqual(idOf("اشرحلي كلمة سلام"), "botinfo");
  assert.equal(idOf("اشرحلي كلمة سلام"), null);
  // «يعني ايه الكود بتاعي غلط» extracts no meaning word (3 content
  // words → null from the meaning branch). It now answers get-code
  // via the «يعني ايه الكود» phrase (before: null) — the code-error
  // path is untouched («الكود بتاعي غلط» alone is still codeError).
  assert.notEqual(idOf("يعني ايه الكود بتاعي غلط"), "meaningWord");
  assert.equal(idOf("يعني ايه الكود بتاعي غلط"), "getcode");
  assert.equal(idOf("الكود بتاعي غلط"), "codeError");
});

test("excluded: the exam-gating question gets NO answer", () => {
  assert.equal(
    matchFaq("انا دخلت اول امتحان مش راضي ادخل الامتحان الثاني"),
    null,
  );
  // …but a plain exam ask DOES enter the electronic exam now (user
  // 4 Dec ~07:09): the gating question stays excluded only because it
  // has no want/verb word next to the exam word.
  assert.equal(idOf("فين الامتحان الالكتروني"), "electronicExam");
  assert.equal(idOf("عايز ادخل الامتحان"), "electronicExam");
});

test("no-match: empty and punctuation-only messages", () => {
  assert.equal(matchFaq(""), null);
  assert.equal(matchFaq("   "), null);
  assert.equal(matchFaq("؟؟؟"), null);
});

test("FAQ ids are stable per intent", () => {
  assert.equal(idOf("عايز الرقم الكودي"), "getcode");
  assert.equal(idOf("عايز اتعلم قبطي"), "learning");
  assert.equal(idOf("ده بوت ولا شخص؟"), "botinfo");
  assert.equal(idOf("عايز احمل البرنامج"), "download");
  assert.equal(idOf("ازاي اخد الشهاده"), "certificate");
  assert.equal(idOf("عايز الكيبورد"), "keyboard");
  assert.equal(idOf("اكتب اسمي بالقبطي"), "name");
  assert.equal(idOf("عايز الشفوي"), "oralQuiz");
  assert.equal(idOf("عايز امتحن"), "electronicExam");
  assert.equal(idOf("الكود غلط في الامتحان"), "codeError");
  assert.equal(idOf("ترجم السلام عليكم"), "translatePhrase");
  assert.equal(idOf("ترجم سلام"), "translateOneWord");
});

test("name extraction: the name in the message rides on the result", () => {
  assert.deepEqual(matchFaq("محتاج اسم مينا"), { id: "name", name: "مينا" });
  assert.deepEqual(matchFaq("عايز اسم جرجس"), { id: "name", name: "جرجس" });
  assert.deepEqual(matchFaq("عايز اسم مارينا"), { id: "name", name: "مارينا" });
  assert.deepEqual(matchFaq("I need the name Mina"), { id: "name", name: "Mina" });
  assert.deepEqual(matchFaq("ich brauche den Namen Mina"), { id: "name", name: "Mina" });
  assert.deepEqual(matchFaq("j'ai besoin du nom Mina"), { id: "name", name: "Mina" });
  assert.deepEqual(matchFaq("ترجم اسم مينا"), { id: "name", name: "مينا" });
  assert.deepEqual(matchFaq("عايز اسم بوتروس"), { id: "name", name: "بوتروس" });
  // Names starting with «و»/«ب» survive the clitic check («وليد», «باسم»).
  assert.deepEqual(matchFaq("عايز اسم وليد"), { id: "name", name: "وليد" });
  assert.deepEqual(matchFaq("عايز اسم باسم"), { id: "name", name: "باسم" });
  // No name in the message → null: the caller falls back to the
  // registered name, else asks directly.
  assert.deepEqual(matchFaq("عايز اسمي"), { id: "name", name: null });
  assert.deepEqual(matchFaq("اكتب اسمي بالقبطي"), { id: "name", name: null });
  assert.deepEqual(matchFaq("write my name in Coptic"), { id: "name", name: null });
  assert.deepEqual(matchFaq("ترجم اسمي"), { id: "name", name: null });
  assert.deepEqual(matchFaq("translate my name"), { id: "name", name: null });
  // A kinship word is not a name («اسم امي» names a person, not a name
  // string) — the caller falls back to the registered name / asks.
  assert.deepEqual(matchFaq("اكتب اسم امي بالقبطي"), { id: "name", name: null });
  // Two-part names stay whole (user 8 Dec 2026: «روماني صفوت» is one
  // two-part name — the bot must write both parts, not just the first).
  assert.deepEqual(matchFaq("عايز اسم مينا جرجس"), { id: "name", name: "مينا جرجس" });
  assert.deepEqual(matchFaq("اكتبلي اسم روماني صفوت"), { id: "name", name: "روماني صفوت" });
  assert.deepEqual(matchFaq("محتاج اسم روماني صفوت"), { id: "name", name: "روماني صفوت" });
  assert.deepEqual(matchFaq("اكتبلي اسم مينا"), { id: "name", name: "مينا" });
  assert.deepEqual(matchFaq("اكتب اسم عبد الله"), { id: "name", name: "عبد الله" });
  assert.deepEqual(matchFaq("I need the name Romany Safwat"), { id: "name", name: "Romany Safwat" });
  // Trailing framing ends the name: urgency / politeness are not part
  // of it («محتاج اسم مينا ضروري» → «مينا»).
  assert.deepEqual(matchFaq("محتاج اسم مينا ضروري"), { id: "name", name: "مينا" });
  assert.deepEqual(matchFaq("اكتبلي اسم روماني صفوت لو سمحت"), { id: "name", name: "روماني صفوت" });
  // A thing's name is still not a person («اكتبلي اسم الدرس»).
  assert.notEqual(matchFaq("اكتبلي اسم الدرس")?.id, "name");
});

// ---------------------------------------------------------------------------
// Multilingual (English/German/French): the same questions, the same
// Arabic answers. Accented and unaccented forms both match.
// ---------------------------------------------------------------------------

test("multilingual get-code: EN/DE/FR asks enter the get-code flow", () => {
  for (const text of [
    "how do I get the code", "how do I get code", "I forgot my code",
    "where is my code", "the code doesn't work",
    "I lost my code", "I can't remember my code", "I need my code",
    "I didn't receive my code", "HOW DO I GET THE CODE",
  ]) assert.equal(idOf(text), "getcode", text);
  for (const text of [
    "wie bekomme ich den Code", "ich habe meinen Code vergessen",
    "der Code funktioniert nicht", "wo ist mein Code",
    "ich habe meinen Code verloren",
    "ich brauche meinen Code", "Wie bekomme ich den code",
  ]) assert.equal(idOf(text), "getcode", text);
  for (const text of [
    "comment obtenir le code", "j'ai oublié mon code",
    "le code ne fonctionne pas", "où est mon code",
    "j'ai perdu mon code", "mon code est faux", "je veux mon code",
    "comment récupérer le code",
  ]) assert.equal(idOf(text), "getcode", text);
});

test("multilingual learning: EN/DE/FR asks enter the learning flow", () => {
  for (const text of [
    "I want to learn Coptic", "how do I start", "how to learn",
    "teach me Coptic", "I want to learn", "where are the lessons",
    "I want to learn level two", "lessons for level one",
    "I don't know where to start", "I can't find the lessons",
    "how do I learn Coptic",
  ]) assert.equal(idOf(text), "learning", text);
  for (const text of [
    "ich möchte Koptisch lernen", "wie fange ich an", "Koptisch lernen",
    "wie kann ich Koptisch lernen", "ich will Koptisch lernen",
    "wo sind die Lektionen", "ich finde die Lektionen nicht",
  ]) assert.equal(idOf(text), "learning", text);
  for (const text of [
    "je veux apprendre le copte", "comment commencer", "apprendre le copte",
    "je voudrais apprendre le copte", "où sont les leçons",
    "je ne trouve pas les leçons", "je ne sais pas par où commencer",
  ]) assert.equal(idOf(text), "learning", text);
});

test("multilingual bot-info: EN/DE/FR asks open the main menu", () => {
  for (const text of [
    "what can you do", "are you a bot or a person", "what do you do",
    "who are you", "what is your name", "can you help me",
    "how do I use the bot", "how does the bot work", "I am lost",
    "I don't understand", "I'm new here",
  ]) assert.equal(idOf(text), "botinfo", text);
  for (const text of [
    "was kannst du", "bist du ein Bot oder ein Mensch", "wer bist du",
    "wie heißt du", "kannst du mir helfen", "ich bin verloren",
    "ich verstehe nicht", "wie funktioniert der Bot",
  ]) assert.equal(idOf(text), "botinfo", text);
  for (const text of [
    "que peux-tu faire", "es-tu un robot ou une personne", "qui es-tu",
    "comment t'appelles-tu", "tu peux m'aider", "je suis perdu",
    "je ne comprends pas", "comment ça marche",
  ]) assert.equal(idOf(text), "botinfo", text);
});

test("multilingual download: EN/DE/FR asks send the download content", () => {
  for (const text of [
    "how do I download the app", "I can't download the app",
    "download link", "where is the download link",
    "how do I install the app", "the app won't download",
    "send me the link",
  ]) assert.equal(idOf(text), "download", text);
  for (const text of [
    "wie lade ich die App herunter", "ich kann die App nicht herunterladen",
    "wo ist der Download-Link", "wo kann ich die App herunterladen",
  ]) assert.equal(idOf(text), "download", text);
  for (const text of [
    "comment télécharger l'application", "je n'arrive pas à télécharger l'application",
    "lien de téléchargement", "où est le lien de téléchargement",
  ]) assert.equal(idOf(text), "download", text);
});

test("multilingual certificate: EN/DE/FR asks open the level choice", () => {
  for (const text of [
    "how do I get the certificate", "I want the certificate",
    "when do I get the certificate", "where is my certificate",
    "I finished and want the certificate",
  ]) assert.equal(idOf(text), "certificate", text);
  for (const text of [
    "wie bekomme ich das Zertifikat", "ich möchte das Zertifikat",
    "wann bekomme ich das Zertifikat", "wo ist mein Zertifikat",
  ]) assert.equal(idOf(text), "certificate", text);
  for (const text of [
    "comment obtenir le certificat", "je veux le certificat",
    "quand est-ce que je reçois le certificat", "où est mon certificat",
  ]) assert.equal(idOf(text), "certificate", text);
});

test("multilingual keyboard: EN/DE/FR asks open the keyboard", () => {
  for (const text of [
    "Coptic keyboard", "how do I type in Coptic", "where is the Coptic keyboard",
    "how can I write in Coptic", "I want the Coptic keyboard",
  ]) assert.equal(idOf(text), "keyboard", text);
  for (const text of [
    "koptische Tastatur", "wie schreibe ich auf Koptisch",
    "wie kann ich auf Koptisch schreiben",
  ]) assert.equal(idOf(text), "keyboard", text);
  for (const text of [
    "clavier copte", "comment écrire en copte", "je veux le clavier copte",
    "où est le clavier copte",
  ]) assert.equal(idOf(text), "keyboard", text);
});

test("multilingual name: EN/DE/FR asks give the name in Coptic", () => {
  for (const text of [
    "write my name in Coptic", "my name in Coptic",
    "how do I write my name in Coptic", "I want my name in Coptic",
  ]) assert.equal(idOf(text), "name", text);
  for (const text of [
    "schreib meinen Namen auf Koptisch", "mein Name auf Koptisch",
    "wie schreibe ich meinen Namen auf Koptisch",
  ]) assert.equal(idOf(text), "name", text);
  for (const text of [
    "écris mon nom en copte", "mon nom en copte",
    "comment écrire mon nom en copte",
  ]) assert.equal(idOf(text), "name", text);
});

test("multilingual translate: a phrase is A8, one word is the dictionary", () => {
  assert.equal(answerOf("translate hello world"), A8);
  assert.equal(answerOf("translate this sentence"), A8);
  assert.equal(answerOf("translate"), A8);
  assert.equal(answerOf("can you translate this sentence"), A8);
  assert.deepEqual(matchFaq("translate grace"), { id: "translateOneWord", word: "grace" });
  assert.deepEqual(matchFaq("translate hello"), { id: "translateOneWord", word: "hello" });
  assert.deepEqual(matchFaq("how do I translate grace"), { id: "translateOneWord", word: "grace" });
  assert.equal(answerOf("übersetze diesen Satz"), A8);
  assert.equal(answerOf("übersetze diesen Text"), A8);
  assert.equal(answerOf("übersetze"), A8);
  assert.deepEqual(matchFaq("übersetze Liebe"), { id: "translateOneWord", word: "liebe" });
  assert.equal(answerOf("traduis cette phrase"), A8);
  assert.equal(answerOf("traduis ce texte"), A8);
  assert.equal(answerOf("traduis"), A8);
  assert.deepEqual(matchFaq("traduis amour"), { id: "translateOneWord", word: "amour" });
  // «translate my name» is a name ask, not a translation.
  assert.equal(idOf("translate my name"), "name");
  assert.equal(idOf("übersetze meinen Namen"), "name");
  assert.equal(idOf("traduis mon nom"), "name");
  assert.equal(idOf("ترجم اسم مينا"), "name");
  // …unless the other word names a thing («ترجم اسم الكتاب» → A8).
  assert.equal(answerOf("ترجم اسم الكتاب"), A8);
  // Translate-as-topic still goes to learning, in every language.
  assert.equal(idOf("I want to learn translation"), "learning");
  assert.equal(idOf("ich möchte Übersetzung lernen"), "learning");
  assert.equal(idOf("je veux apprendre la traduction"), "learning");
  // A bare noun request with a politeness word names no word → A8.
  assert.equal(answerOf("ممكن ترجمه"), A8);
  assert.equal(answerOf("can I have a translation"), A8);
});

test("multilingual meaning: «what does X mean» searches X itself", () => {
  assert.deepEqual(matchFaq("what does grace mean"), { id: "meaningWord", word: "grace" });
  assert.deepEqual(matchFaq("what is the meaning of love"), { id: "meaningWord", word: "love" });
  assert.deepEqual(matchFaq("what does grace mean in Coptic"), { id: "meaningWord", word: "grace" });
  assert.deepEqual(matchFaq("what is the meaning of the word grace"), { id: "meaningWord", word: "grace" });
  assert.deepEqual(matchFaq("was bedeutet Liebe"), { id: "meaningWord", word: "liebe" });
  assert.deepEqual(matchFaq("was heißt Liebe auf Koptisch"), { id: "meaningWord", word: "liebe" });
  assert.deepEqual(matchFaq("was bedeutet das Wort Liebe"), { id: "meaningWord", word: "liebe" });
  assert.deepEqual(matchFaq("que signifie amour"), { id: "meaningWord", word: "amour" });
  assert.deepEqual(matchFaq("c'est quoi amour"), { id: "meaningWord", word: "amour" });
  assert.deepEqual(matchFaq("que veut dire amour"), { id: "meaningWord", word: "amour" });
  // A meaning question about a FEATURE word is not a dictionary
  // question — same as Arabic «يعني ايه تعلم» → null.
  assert.equal(matchFaq("what does learn mean"), null);
  assert.equal(matchFaq("what does the code mean"), null);
  assert.equal(matchFaq("what does the certificate mean"), null);
  assert.equal(matchFaq("what does translate mean"), null);
  assert.equal(matchFaq("was bedeutet lernen"), null);
  assert.equal(matchFaq("que signifie apprendre"), null);
  // 0 or 2+ content words → no extraction.
  assert.equal(matchFaq("what does it mean"), null);
  assert.equal(matchFaq("what does the holy spirit mean"), null);
});

// ---------------------------------------------------------------------------
// Name-need: «محتاج اسم مينا» and its EN/DE/FR twins.
// ---------------------------------------------------------------------------

test("name-need: want/need + a name word names a PERSON → the name in Coptic", () => {
  for (const text of [
    "محتاج اسم مينا", "عايز اسم جرجس", "عايز اسمي", "محتاج اسمي",
    "ابعتلي اسمي بالقبطي", "عايز اسمي بالقبطي", "عايز اسم مينا",
    "عايز اسم مارينا",
  ]) assert.equal(idOf(text), "name", text);
  for (const text of [
    "I need the name Mina", "I want my name", "I need my name",
    "send me my name",
  ]) assert.equal(idOf(text), "name", text);
  for (const text of [
    "ich brauche den Namen Mina", "ich möchte meinen Namen",
    "ich will meinen Namen",
  ]) assert.equal(idOf(text), "name", text);
  for (const text of [
    "je veux mon nom", "j'ai besoin du nom Mina", "je voudrais mon nom",
  ]) assert.equal(idOf(text), "name", text);
});

test("name-need guardrail: «اسم» of a THING is not a person", () => {
  // «عايز اسم الدرس» still reaches learning via «درس» — but never name.
  assert.equal(idOf("عايز اسم الدرس"), "learning");
  assert.notEqual(idOf("عايز اسم الدرس"), "name");
  assert.equal(matchFaq("اسم الكتاب ايه"), null);
  assert.equal(matchFaq("اسم التطبيق ايه"), null);
  assert.equal(matchFaq("عايز اسم الكتاب"), null);
  assert.equal(idOf("I want the name of the lesson"), "learning");
  assert.notEqual(idOf("I want the name of the lesson"), "name");
  assert.equal(matchFaq("der Name der Lektion"), null);
  assert.equal(matchFaq("le nom de la leçon"), null);
  assert.equal(matchFaq("I want the name of the app"), null);
  // «بوتروس» contains «بوت» as a substring — it is still a person.
  assert.equal(idOf("عايز اسم بوتروس"), "name");
});

// ---------------------------------------------------------------------------
// Deep anticipation: dialects, code-switching, bare commands, word+«؟»,
// typos, vague phrasings, statements-as-facts, level-specific asks.
// ---------------------------------------------------------------------------

test("dialects: Levantine/Gulf/Maghrebi/MSA want/how words work", () => {
  assert.equal(idOf("بدي أتعلم"), "learning");
  assert.equal(idOf("بدي اتعلم قبطي"), "learning");
  assert.equal(idOf("كيف أتعلم"), "learning");
  assert.equal(idOf("شلون أتعلم"), "learning");
  assert.equal(idOf("كيفاش نتعلم"), "learning");
  assert.equal(idOf("بغيت نتعلم"), "learning");
  assert.equal(idOf("ابغى اتعلم"), "learning");
  assert.equal(idOf("أريد الكود"), "getcode");
  assert.equal(idOf("بدي الكود"), "getcode");
  assert.equal(idOf("وين الكود"), "getcode");
  assert.equal(idOf("وين الدروس"), "learning");
  assert.equal(idOf("وين الشهاده"), "certificate");
  assert.equal(idOf("وين الكيبورد"), "keyboard");
  assert.equal(idOf("اريد الشهاده"), "certificate");
  assert.equal(idOf("كيف احصل على الكود"), "getcode");
  assert.equal(idOf("كيف اخذ الشهاده"), "certificate");
  assert.equal(idOf("كيف انزل التطبيق"), "download");
  assert.equal(idOf("من وين ابدا"), "learning");
  assert.equal(idOf("كيف ابدا"), "learning");
});

test("code-switching: Arabic intent words + an English keyword still match", () => {
  assert.equal(idOf("عايز اتعلم Coptic"), "learning");
  assert.equal(idOf("I want اتعلم قبطي"), "learning");
  assert.equal(idOf("الكود code"), "getcode");
  assert.equal(idOf("فين ال download"), "download");
  assert.equal(idOf("عايز ال certificate"), "certificate");
  assert.equal(idOf("I want الكود"), "getcode");
  assert.equal(idOf("where is الكود"), "getcode");
  assert.equal(idOf("عايز ال keyboard"), "keyboard");
  assert.equal(idOf("I want اتعلم"), "learning");
});

test("slash rule: bare command names without the slash are dictionary words, not intents", () => {
  for (const word of ["getcode", "GetCode", "learnhere", "menu", "copticname", "links", "start", "keyboard"]) {
    assert.equal(matchFaq(word), null, `bare command name must not match: ${word}`);
  }
  // With the slash they are commands, never FAQ input — the matcher
  // passes them through and handleUpdate routes them.
  for (const text of ["/start", "/getcode", "/learnhere", "/copticname", "/links", "/keyboard"]) {
    assert.equal(matchFaq(text), null, `command must not match: ${text}`);
  }
});

test("word + «؟»: a bare intent word with a question mark is a question", () => {
  assert.equal(idOf("الكود؟"), "getcode");
  assert.equal(idOf("الشهادة؟"), "certificate");
  assert.equal(idOf("الدروس؟"), "learning");
  assert.equal(idOf("الكيبورد؟"), "keyboard");
  assert.equal(idOf("التطبيق؟"), "download");
  assert.equal(idOf("code?"), "getcode");
  assert.equal(idOf("certificate?"), "certificate");
  assert.equal(idOf("lessons?"), "learning");
  assert.equal(idOf("keyboard?"), "keyboard");
  assert.equal(idOf("app?"), "download");
  assert.equal(idOf("الكوود؟"), "getcode");
  // …but a dictionary word + «؟» stays a lookup.
  assert.equal(matchFaq("سلام؟"), null);
  assert.equal(matchFaq("نعمه؟"), null);
  assert.equal(matchFaq("grace?"), null);
});

test("typos and missing spaces: the second-chance pass still understands", () => {
  assert.equal(idOf("عايز الكوود"), "getcode");
  assert.equal(idOf("الكوود مش شغال"), "getcode");
  assert.equal(idOf("عايزاتعلم"), "learning");
  assert.equal(idOf("عايز اتعلمم قبطي"), "learning");
  assert.equal(idOf("عايز الشهادهه"), "certificate");
  assert.equal(idOf("فينن الكود"), "getcode");
  // …but a bare typo'd word alone is still a dictionary lookup.
  assert.equal(matchFaq("الكوود"), null);
  assert.equal(matchFaq("اتعلمم"), null);
  assert.equal(matchFaq("نعمه"), null);
});

test("vague and indirect phrasings land on the closest intent", () => {
  assert.equal(idOf("مش عارف أبدأ منين"), "learning");
  assert.equal(idOf("أنا جديد ومش عارف أعمل إيه"), "botinfo");
  assert.equal(idOf("ممكن تساعدني"), "botinfo");
  assert.equal(idOf("أنا تايه"), "botinfo");
  assert.equal(idOf("مش فاهم حاجة"), "botinfo");
  assert.equal(idOf("مش فاهم حاجه"), "botinfo");
  assert.equal(idOf("I am lost"), "botinfo");
  assert.equal(idOf("I don't understand"), "botinfo");
  assert.equal(idOf("I'm new here"), "botinfo");
  assert.equal(idOf("I don't know what to do"), "botinfo");
  assert.equal(idOf("I don't know where to start"), "learning");
  assert.equal(idOf("ich bin verloren"), "botinfo");
  assert.equal(idOf("ich verstehe nicht"), "botinfo");
  assert.equal(idOf("je suis perdu"), "botinfo");
  assert.equal(idOf("je ne comprends pas"), "botinfo");
  assert.equal(idOf("je ne sais pas par où commencer"), "learning");
  assert.equal(idOf("ازاي استخدم البوت"), "botinfo");
  assert.equal(idOf("how do I use the bot"), "botinfo");
});

test("statements phrased as facts match the underlying intent", () => {
  assert.equal(idOf("الكود مش راضي يطلع"), "getcode");
  assert.equal(idOf("الكود مش واصلني"), "getcode");
  assert.equal(idOf("ناسي الكود"), "getcode");
  assert.equal(idOf("مش عارف الكود بتاعي"), "getcode");
  assert.equal(idOf("الشهادة لسه مطلعتش"), "certificate");
  assert.equal(idOf("الشهاده موصلتش"), "certificate");
  assert.equal(idOf("التطبيق مش بينزل عندي"), "download");
  assert.equal(idOf("حملت التطبيق ومش شغال"), "download");
  assert.equal(idOf("نزلت البرنامج ومش بيفتح"), "download");
  assert.equal(idOf("مش لاقي الدروس"), "learning");
  assert.equal(idOf("the app won't download"), "download");
  assert.equal(idOf("my code doesn't work"), "getcode");
  assert.equal(idOf("I forgot my code"), "getcode");
  assert.equal(answerOf("the bot is not working"), null);
});

test("level-specific asks point to learning", () => {
  assert.equal(idOf("عايز اتعلم المستوى التاني"), "learning");
  assert.equal(idOf("دروس المستوى الأول فين"), "learning");
  assert.equal(idOf("عايز دروس المستوى الثاني"), "learning");
  assert.equal(idOf("I want to learn level two"), "learning");
  assert.equal(idOf("lessons for level one"), "learning");
  assert.equal(idOf("the first lesson"), "learning");
});

test("no-match: bare English/German/French words stay dictionary lookups", () => {
  for (const word of ["grace", "Liebe", "amour", "love", "code", "lesson", "bot", "exam", "oral"]) {
    assert.equal(matchFaq(word), null, `bare word must not match: ${word}`);
  }
});

// ---------------------------------------------------------------------------
// Worker integration: the harness from test/worker.test.js — a real update
// posted to the worker, Telegram calls captured. Proves the wiring (name
// gate first, sessions first, FAQ before dictionary search), not just the
// matcher in isolation.
// ---------------------------------------------------------------------------
const token = "test-token";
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
const env = { TELEGRAM_BOT_TOKEN: token, WEBHOOK_SECRET: secret, ASSETS: fakeAssets, VOICE_CAPTION: "off" };
const ADMIN = 813894692;

function fakeTelegramApi(calls) {
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body;
    const payload = !body ? null : typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body.entries());
    calls.push({ url: String(url), options, payload });
    return Response.json({ ok: true, result: { message_id: 900 } });
  };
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
  return { store, object, idFromName: (name) => name, get: () => ({ fetch: (url, options) => object.fetch(new Request(url, options)) }) };
}

function updateRequest(update, headers = {}) {
  return new Request("https://bot.test/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-telegram-bot-api-secret-token": secret,
      ...headers,
    },
    body: JSON.stringify(update),
  });
}

const sendMessagesTo = (calls, chatId) =>
  calls.filter((c) => c.url.endsWith("/sendMessage") && c.payload?.chat_id === chatId);

// Register a test user the way a real student does: /start, then their
// full name. The calls buffer keeps the welcome + help behind.
async function registerTestUser(kvEnv, calls, chatId, name = "مينا جرجس") {
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "/start", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), kvEnv);
  await worker.fetch(updateRequest({
    message: { message_id: 2, text: name, chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 2 },
  }), kvEnv);
}

test("worker: a certificate question opens the level choice by number", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9101;
  await registerTestUser(kvEnv, calls, chatId);
  calls.length = 0;
  const response = await worker.fetch(updateRequest({
    message: { message_id: 3, text: "عايز الشهاده", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  assert.equal(response.status, 200);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1, "the bot must reply to the user");
  assert.equal(toUser[0].payload.text, FAQ_CERT_LEVEL_TEXT);
  assert.equal(toUser[0].payload.reply_markup, undefined, "the level choice is plain text, no buttons");
  assert.ok(
    !toUser.some((c) => String(c.payload.text ?? "").includes("اكتب الأمر")),
    "no pointer text anywhere in the reply",
  );
  assert.ok(
    !toUser.some((c) => String(c.payload.text ?? "").includes("<b>الكلمة:</b>")),
    "no dictionary card must be sent for an FAQ question",
  );
  // Answering 1 enters the level-1 cert flow: it asks for the code.
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 4, text: "1", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 4 },
  }), kvEnv);
  const afterOne = sendMessagesTo(calls, chatId);
  assert.ok(afterOne.length >= 1);
  assert.equal(afterOne[0].payload.text, "أدخل الرقم الكودي. ");
});

test("worker: an English get-code question starts the get-code flow at the phone step", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9116;
  await registerTestUser(kvEnv, calls, chatId);
  calls.length = 0;
  const response = await worker.fetch(updateRequest({
    message: { message_id: 3, text: "how do I get the code", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  assert.equal(response.status, 200);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1, "the bot must reply to the user");
  assert.equal(toUser[0].payload.text, "📱 اكتب رقم موبايلك:");
  assert.equal(toUser[0].payload.reply_markup, undefined, "the phone prompt is plain text, no buttons");
});

test("worker: «محتاج اسم مينا» answers with the name in Coptic directly", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9117;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "محتاج اسم مينا", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, "كتابة اسمك بالقبطية: Ⲙⲏⲛⲁ");
});

test("worker: «اكتبلي اسم روماني صفوت» answers with BOTH parts in Coptic (user 8 Dec 2026)", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9118;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "اكتبلي اسم روماني صفوت", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, "كتابة اسمك بالقبطية: Ⲣⲟⲩⲙⲁⲛⲓ Ⲥⲁϥⲟⲩⲧ");
});

test("worker: a phrase-translation request gets «الخاصية دي غير متاحة»", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9102;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "ترجم السلام عليكم", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, A8);
});

test("worker: «ترجم سلام» searches the word «سلام», not the raw phrase", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const directId = 9106;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "سلام", chat: { id: directId, type: "private" }, from: { id: directId, first_name: "Test" }, date: 1 },
  }), env);
  const direct = sendMessagesTo(calls, directId);
  assert.ok(direct.length >= 1, "a plain «سلام» search must answer");
  calls.length = 0;
  const viaFaqId = 9107;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "ترجم سلام", chat: { id: viaFaqId, type: "private" }, from: { id: viaFaqId, first_name: "Test" }, date: 1 },
  }), env);
  const viaFaq = sendMessagesTo(calls, viaFaqId);
  assert.ok(viaFaq.length >= 1, "«ترجم سلام» must answer");
  assert.notEqual(viaFaq[0].payload.text, A8, "one-word translate is the dictionary, never A8");
  assert.equal(viaFaq[0].payload.text, direct[0].payload.text, "«ترجم سلام» must search «سلام» exactly");
});

test("worker: «عايز اعرف معنى كلمة نعمة» searches «نعمة», not the raw sentence", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const directId = 9108;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "نعمة", chat: { id: directId, type: "private" }, from: { id: directId, first_name: "Test" }, date: 1 },
  }), env);
  const direct = sendMessagesTo(calls, directId);
  assert.ok(direct.length >= 1, "a plain «نعمة» search must answer");
  calls.length = 0;
  const viaFaqId = 9109;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "عايز اعرف معنى كلمة نعمة", chat: { id: viaFaqId, type: "private" }, from: { id: viaFaqId, first_name: "Test" }, date: 1 },
  }), env);
  const viaFaq = sendMessagesTo(calls, viaFaqId);
  assert.ok(viaFaq.length >= 1, "«عايز اعرف معنى كلمة نعمة» must answer");
  assert.equal(viaFaq[0].payload.text, direct[0].payload.text, "the meaning question must search «نعمة» exactly");
});

test("worker: a plain dictionary word still searches (control)", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9103;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "ⲁⲃⲏⲧ", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.match(toUser[0].payload.text, /<b>الكلمة:<\/b> ⲁⲃⲏⲧ/u);
});

test("worker: a question in the name gate is ANSWERED, then the name is re-asked (9 Dec 2026)", async () => {
  // The old behaviour (question → NAME_RETRY_TEXT, FAQ must not fire)
  // is gone: a question typed instead of a name must never be
  // REGISTERED as the name — «ازاي اخد الشهاده؟» is answered with the
  // certificate level choice, the name prompt is re-sent, and the gate
  // stays open until a real name arrives.
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9104;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "/start", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), kvEnv);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 2, text: "ازاي اخد الشهاده؟", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 2 },
  }), kvEnv);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 2, "the FAQ answer AND the name re-prompt must both be sent");
  assert.equal(toUser[0].payload.text, FAQ_CERT_LEVEL_TEXT, "the certificate level choice fires in the gate");
  assert.ok(
    toUser.some((c) => c.payload.text === "مرحبًا بك! يبدو أنك تستخدم البوت لأول مرة، الرجاء إدخال اسمك بدون رموز للبدء في استخدام القاموس القبطي الناطق."),
    "the name prompt is re-sent after the FAQ answer",
  );
  assert.ok(!toUser.some((c) => c.payload.text === "الرجاء إدخال اسمك صحيحاً بالحروف فقط بدون رموز ولا أرقام."), "no name-retry text for a question");
  // The gate stays open: a real name still registers (welcome photo +
  // commands list), proving the question was not registered as a name.
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "مينا جرجس", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  const photos = calls.filter((c) => c.url.endsWith("/sendPhoto") && String(c.payload?.chat_id) === String(chatId));
  assert.ok(photos.length >= 1, "the real name registers: the welcome photo is sent");
  const afterName = sendMessagesTo(calls, chatId);
  assert.ok(afterName.some((c) => String(c.payload.text ?? "").includes("القاموس القبطي الناطق — الأوامر")), "the commands list follows registration");
});

test("worker: «يعني ايه مريم» in the name gate searches مريم, never registers it as a name", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9130;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "/start", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), kvEnv);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 2, text: "يعني ايه مريم", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 2 },
  }), kvEnv);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 2, "the word search AND the name re-prompt must both be sent");
  assert.notEqual(toUser[0].payload.text, "مرحبًا بك! يبدو أنك تستخدم البوت لأول مرة، الرجاء إدخال اسمك بدون رموز للبدء في استخدام القاموس القبطي الناطق.", "the first reply is the search, not the name prompt");
  assert.ok(
    toUser.some((c) => c.payload.text === "مرحبًا بك! يبدو أنك تستخدم البوت لأول مرة، الرجاء إدخال اسمك بدون رموز للبدء في استخدام القاموس القبطي الناطق."),
    "the name prompt is re-sent after the search",
  );
  assert.ok(!toUser.some((c) => c.payload.text === "الرجاء إدخال اسمك صحيحاً بالحروف فقط بدون رموز ولا أرقام."), "no name-retry text for a meaning question");
  const photos = calls.filter((c) => c.url.endsWith("/sendPhoto") && String(c.payload?.chat_id) === String(chatId));
  assert.equal(photos.length, 0, "no welcome photo: the question was not registered as a name");
  // The gate stays open: a real name still registers.
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "مينا جرجس", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  const photosAfter = calls.filter((c) => c.url.endsWith("/sendPhoto") && String(c.payload?.chat_id) === String(chatId));
  assert.ok(photosAfter.length >= 1, "the real name registers after the question");
});

test("worker: «اشرح البوت دا» in the name gate shows the main menu, then re-asks for the name", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9131;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "/start", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), kvEnv);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 2, text: "اشرح البوت دا", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 2 },
  }), kvEnv);
  const photos = calls.filter((c) => c.url.endsWith("/sendPhoto") && String(c.payload?.chat_id) === String(chatId));
  assert.ok(photos.length >= 1, "the bot-info answer starts with the welcome photo");
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.some((c) => String(c.payload.text ?? "").includes("القاموس القبطي الناطق — الأوامر")), "the commands list is shown");
  assert.ok(
    toUser.some((c) => c.payload.text === "مرحبًا بك! يبدو أنك تستخدم البوت لأول مرة، الرجاء إدخال اسمك بدون رموز للبدء في استخدام القاموس القبطي الناطق."),
    "the name prompt is re-sent after the menu",
  );
  // The gate stays open: a real name still registers.
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "مينا جرجس", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  const photosAfter = calls.filter((c) => c.url.endsWith("/sendPhoto") && String(c.payload?.chat_id) === String(chatId));
  assert.ok(photosAfter.length >= 1, "the real name registers after the bot-info answer");
});

test("worker: a non-question in the name gate still gets the name retry (null path)", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9132;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "/start", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), kvEnv);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 2, text: "مينا123", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 2 },
  }), kvEnv);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, "الرجاء إدخال اسمك صحيحاً بالحروف فقط بدون رموز ولا أرقام.");
});

test("worker: an open /copticname session beats the FAQ match", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9105;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "/copticname", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), kvEnv);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 2, text: "عايز الرقم الكودي؟", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 2 },
  }), kvEnv);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  // The open session consumes the text as a name (it transliterates it) —
  // the point is the FAQ answer never fires inside the session.
  assert.match(toUser[0].payload.text, /^كتابة اسمك بالقبطية:/u);
  assert.ok(!toUser.some((c) => c.payload.text === "📱 اكتب رقم موبايلك:"), "the FAQ answer must not fire inside a /copticname session");
});

test("worker: /getcode, /learnhere, /copticname, /links and /start all exist", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  // /links and /start answer without a user store round trip; /getcode,
  // /learnhere and /copticname need the store — all must answer, none
  // may fall through to "اكتب الكلمة مباشرة للبحث".
  for (const [command, chatId] of [["/links", 9111], ["/start", 9112], ["/getcode", 9113], ["/learnhere", 9114], ["/copticname", 9115]]) {
    calls.length = 0;
    const response = await worker.fetch(updateRequest({
      message: { message_id: 1, text: command, chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
    }), kvEnv);
    assert.equal(response.status, 200, command);
    const toUser = sendMessagesTo(calls, chatId);
    assert.ok(toUser.length >= 1, `${command} must answer`);
    assert.notEqual(toUser[0].payload.text, "اكتب الكلمة مباشرة للبحث أو استخدم /start للبدء.", command);
  }
  void ADMIN;
});

test("worker: a learning question opens the level choice; ٢ opens level 2", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9120;
  await registerTestUser(kvEnv, calls, chatId);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "عايز اتعلم قبطي", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  let toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, FAQ_LEARN_LEVEL_TEXT);
  // A wrong answer re-sends the choice and the wait stays open.
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 4, text: "5", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 4 },
  }), kvEnv);
  toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, FAQ_LEARN_LEVEL_TEXT);
  // Arabic-Indic ٢ opens level 2. The test env has no stored menus, so
  // the open reports the menu missing — the routing (m_learn_l2) is what
  // this proves; live, the stored level menu opens.
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 5, text: "٢", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 5 },
  }), kvEnv);
  toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, "⚠️ هذه القائمة غير موجودة. أرسل /learnhere لعرض القوائم.");
});

test("worker: an oral-quiz question opens the level choice; ٢ opens level 2", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9127;
  await registerTestUser(kvEnv, calls, chatId);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "عايز احل الشفوي", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  let toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1, "the bot must reply to the user");
  // Same entry as learning: the level choice, no pointer text.
  assert.equal(toUser[0].payload.text, FAQ_LEARN_LEVEL_TEXT);
  assert.equal(toUser[0].payload.reply_markup, undefined, "the level choice is plain text, no buttons");
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 4, text: "٢", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 4 },
  }), kvEnv);
  toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, "⚠️ هذه القائمة غير موجودة. أرسل /learnhere لعرض القوائم.");
});

test("worker: an electronic-exam question opens the level choice; 1 opens level 1", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9128;
  await registerTestUser(kvEnv, calls, chatId);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "عايز امتحن", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  let toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1, "the bot must reply to the user");
  assert.equal(toUser[0].payload.text, FAQ_LEARN_LEVEL_TEXT);
  assert.equal(toUser[0].payload.reply_markup, undefined, "the level choice is plain text, no buttons");
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 4, text: "1", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 4 },
  }), kvEnv);
  toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, "⚠️ هذه القائمة غير موجودة. أرسل /learnhere لعرض القوائم.");
});

test("worker: a code error in the exam gets the exact admin-contact reply with the Telegram link", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9129;
  await registerTestUser(kvEnv, calls, chatId);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "الكود غلط في الامتحان", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1, "the bot must reply to the user");
  assert.equal(toUser[0].payload.text, "تواصل مع المسؤول لحل مشكلتك\nhttps://telegram.me/Abraam55");
  assert.ok(!toUser.some((c) => String(c.payload.text ?? "").includes("facebook.com")), "no Messenger link in the Telegram reply");
  assert.ok(!toUser.some((c) => String(c.payload.text ?? "").includes("wa.me")), "no WhatsApp link in the Telegram reply");
  assert.ok(!toUser.some((c) => String(c.payload.text ?? "").includes("اكتب الأمر")), "no pointer text");
  assert.ok(!toUser.some((c) => String(c.payload.text ?? "").includes("<b>الكلمة:</b>")), "no dictionary card must be sent for a code-error report");
});

test("worker: asking what the bot does shows the MAIN MENU (welcome + commands)", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9121;
  await registerTestUser(kvEnv, calls, chatId);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "ده بوت ولا شخص؟", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  const photos = calls.filter((c) => c.url.endsWith("/sendPhoto") && String(c.payload?.chat_id) === String(chatId));
  assert.ok(photos.length >= 1, "the main menu starts with the welcome photo");
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.some((c) => String(c.payload.text ?? "").includes("القاموس القبطي الناطق — الأوامر")), "the commands list is shown");
  assert.ok(toUser.some((c) => String(c.payload.text ?? "").includes("/keyboard — لوحة مفاتيح قبطية")), "the menu lists the keyboard command");
  assert.ok(!toUser.some((c) => String(c.payload.text ?? "").includes("اكتب الأمر")), "no pointer text");
});

test("worker: asking to download sends the /links LINKS LIST (12 links, no announcement)", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9122;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "عايز احمل البرنامج", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.equal(toUser.length, 1, "the download intent sends exactly one message: the links list");
  const links = String(toUser[0].payload.text ?? "");
  // Verbatim the canonical 12-link list (user's 5 first, then the 7
  // remaining links from the announcement, in announcement order).
  const canonical = readFileSync(resolve(testRoot, "test", "fixtures", "links-list-v1-full.txt"), "utf8");
  assert.equal(links, canonical, "the download reply is the canonical 12-link list byte-for-byte");
  for (const url of ["https://is.gd/copticdictionary", "https://copticdictionry.neocities.org/", "https://t.me/Coptic_Dictionary_bot", "https://m.me/Copticdictionary", "https://wa.me/message/WSYPILDL7WV7C1", "https://copticdictionry.neocities.org/iphone", "https://is.gd/khmi_iphone_vid", "https://is.gd/khmi_windows", "https://is.gd/khmi_mac_m1", "https://is.gd/khmi_mac_intel", "https://is.gd/khmi_linux", "https://t.me/Coptic2_bot"]) {
    assert.ok(links.includes(url), `the links list must contain ${url}`);
  }
  assert.ok(!links.includes("إطلاق النسخة الثانية"), "no announcement text in the download reply");
  const photos = calls.filter((c) => c.url.endsWith("/sendPhoto") && String(c.payload?.chat_id) === String(chatId));
  assert.equal(photos.length, 0, "no poster photo for the download intent");
  assert.ok(!toUser.some((c) => String(c.payload.text ?? "").includes("نرجو منك نشر ومشاركة البوست السابق")), "no share closing line for the download intent");
});

test("worker: /donate sends the canonical donate text, one message, no photo", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9124;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "/donate", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.equal(toUser.length, 1, "/donate sends exactly one message: the donate text");
  assert.equal(String(toUser[0].payload.text ?? ""), DONATE_TEXT, "the /donate reply is the canonical text byte-for-byte");
  assert.equal(toUser[0].payload.reply_markup, undefined, "plain text reply, no buttons");
  const photos = calls.filter((c) => c.url.endsWith("/sendPhoto") && String(c.payload?.chat_id) === String(chatId));
  assert.equal(photos.length, 0, "no photo for /donate");
});

test("worker: asking to donate (FAQ) sends the same donate text", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9125;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "عايز اتبرع", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.equal(toUser.length, 1, "the donate intent sends exactly one message");
  assert.equal(String(toUser[0].payload.text ?? ""), DONATE_TEXT);
  assert.ok(!toUser.some((c) => String(c.payload.text ?? "").includes("اكتب الأمر")), "no pointer text");
  assert.ok(!toUser.some((c) => String(c.payload.text ?? "").includes("<b>الكلمة:</b>")), "no dictionary card must be sent for a donate question");
});

test("worker: a donate question inside the awaitingName gate is answered and the name is re-asked", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9126;
  // /start for a first-time user: the bot asks for the name (gate opens).
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "/start", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), kvEnv);
  calls.length = 0;
  // The donate question instead of a name: answered, then the name
  // prompt again — never registered as the name.
  await worker.fetch(updateRequest({
    message: { message_id: 2, text: "عايز اتبرع", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 2 },
  }), kvEnv);
  const toUser = sendMessagesTo(calls, chatId);
  assert.equal(toUser.length, 2, "the gate answers the intent, then re-asks for the name");
  assert.equal(String(toUser[0].payload.text ?? ""), DONATE_TEXT, "first the donate reply");
  assert.ok(String(toUser[1].payload.text ?? "").includes("إدخال اسمك"), "then the name prompt again");
  // The name still registers afterwards — the question was not stored
  // as the name. The /start commands list carries /donate.
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "مينا جرجس", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  const after = sendMessagesTo(calls, chatId);
  const help = after.find((c) => String(c.payload.text ?? "").includes("القاموس القبطي الناطق — الأوامر"));
  assert.ok(help, "registration completes and the commands list is sent");
  assert.ok(String(help.payload.text ?? "").includes("/donate — تبرع لدعم القاموس"), "the /start list carries /donate");
});

test("worker: asking for the keyboard opens the Coptic keyboard composer", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9123;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "عايز الكيبورد القبطي", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.match(String(toUser[0].payload.text ?? ""), /لوحة المفاتيح القبطية/u);
  assert.ok(Array.isArray(toUser[0].payload.reply_markup?.inline_keyboard), "the composer buttons are attached");
});

test("worker: «عايز اسمي» with a registered name answers with that name in Coptic", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9124;
  await registerTestUser(kvEnv, calls, chatId);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "عايز اسمي", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, "كتابة اسمك بالقبطية: Ⲙⲏⲛⲁ Ⲅⲉⲱⲣⲅⲓⲟⲥ");
});

test("worker: «عايز اسمي» with no registered name asks for the name directly", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9125;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "عايز اسمي", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, "✍️ اكتب اسمك بالعربي أو بالإنجليزي:");
});

test("worker: /start shows the main menu; bare «start» is a dictionary search", async () => {
  const kvEnv = { ...env, USERS: fakeKv() };
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9126;
  await registerTestUser(kvEnv, calls, chatId);
  calls.length = 0;
  await worker.fetch(updateRequest({
    message: { message_id: 3, text: "/start", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 3 },
  }), kvEnv);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.some((c) => String(c.payload.text ?? "").includes("القاموس القبطي الناطق — الأوامر")), "/start shows the commands list");
  // Bare «start» (no slash) must NOT open the menu — it searches.
  calls.length = 0;
  const response = await worker.fetch(updateRequest({
    message: { message_id: 4, text: "start", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 4 },
  }), kvEnv);
  assert.equal(response.status, 200);
  const searched = sendMessagesTo(calls, chatId);
  assert.ok(searched.length >= 1, "bare «start» must still answer (as a search)");
  assert.ok(!searched.some((c) => String(c.payload.text ?? "").includes("القاموس القبطي الناطق — الأوامر")), "bare «start» must not show the main menu");
});
