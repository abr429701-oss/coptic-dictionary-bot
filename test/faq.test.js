import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { UserStore } from "../src/index.js";
import { FAQ_ANSWERS, normalizeFaqText, matchFaq } from "../src/faq.js";

// FAQ auto-answer (Telegram only, 4 Dec 2026, user order): a student's
// question gets a POINTER to the command/button that reaches it.
// Answers are the user's approved wording, applied as-is.

const A1 = FAQ_ANSWERS.getcode;
const A2 = FAQ_ANSWERS.learning;
const A3 = FAQ_ANSWERS.botinfo;
const A4 = FAQ_ANSWERS.download;
const A5 = FAQ_ANSWERS.certificate;
const A6 = FAQ_ANSWERS.keyboard;
const A7 = FAQ_ANSWERS.name;
const A8 = FAQ_ANSWERS.translatePhrase;

const answerOf = (text) => matchFaq(text)?.answer ?? null;
const idOf = (text) => matchFaq(text)?.id ?? null;

test("FAQ answers are the approved wording, applied as-is", () => {
  assert.equal(A1, "للحصول على الرقم الكودي اكتب الأمر /getcode واتبع الخطوات");
  assert.equal(A2, "اكتب الأمر /learnhere واختار المستوى الأول — 17 درس، والتاني 10 دروس");
  assert.equal(A3, "اكتب الأمر /start وهتلاقي كل اللي البوت بيعمله");
  assert.equal(A4, "اكتب الأمر /links وهتلاقي روابط التحميل لكل الأجهزة");
  // No pressing anywhere (user 4 Dec ~06:02): type the command, then choose.
  assert.equal(A5, "اكتب الأمر /learnhere واختار المستوى والشهادة واكتب الرقم الكودي");
  assert.equal(A6, "اكتب الأمر /keyboard");
  assert.equal(A7, "اكتب الأمر /copticname واكتب الاسم");
  assert.equal(A8, "الخاصية دي غير متاحة");
  for (const answer of Object.values(FAQ_ANSWERS)) {
    assert.ok(!answer.includes("اضغط"), `no FAQ answer may say «اضغط»: ${answer}`);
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

test("get-code: canonical, fuzzy and paraphrased asks all point to /getcode", () => {
  assert.equal(answerOf("عايز الرقم الكودي"), A1);
  assert.equal(answerOf("ازاي اجيب الرقم الكودي؟"), A1);
  assert.equal(answerOf("إزاى أجيب الرقم الكودى"), A1);
  assert.equal(answerOf("الرقم الكودي غلط"), A1);
  assert.equal(answerOf("الكود بتاعي ضاع"), A1);
  assert.equal(answerOf("عايز الكود"), A1);
  assert.equal(answerOf("how do I get code"), A1);
  assert.equal(answerOf("فين الرقم الكودي"), A1);
  assert.equal(answerOf("ينفع اطلع الرقم الكودي"), A1);
});

test("learning: wanting to learn or asking pronunciation rules points to /learnhere", () => {
  assert.equal(answerOf("عايز اتعلم قبطي"), A2);
  assert.equal(answerOf("ازاي اتعلم"), A2);
  assert.equal(answerOf("عايز اتعلم النطق"), A2);
  assert.equal(answerOf("ايه هي الدروس"), A2);
  assert.equal(answerOf("فين الدروس"), A2);
  assert.equal(answerOf("ايه المستويات"), A2);
  assert.equal(answerOf("قواعد النطق ايه"), A2);
  assert.equal(answerOf("قواعد نطق الحروف"), A2);
  assert.equal(answerOf("ازاي انطق حرف الالف"), A2);
  assert.equal(answerOf("عايز اتعلم القراءة"), A2);
  assert.equal(answerOf("عايز الدرس الاول"), A2);
  assert.equal(answerOf("عايز ادخل الدرس"), A2);
});

test("bot-info: bot-or-person, what it does and its name point to /start", () => {
  assert.equal(answerOf("ده بوت ولا شخص؟"), A3);
  assert.equal(answerOf("انت بوت ولا شخص"), A3);
  assert.equal(answerOf("انت ممكن تساعدني في ايه"), A3);
  assert.equal(answerOf("وظائف البوت؟"), A3);
  assert.equal(answerOf("أنت اسمك إيه"), A3);
  assert.equal(answerOf("البوت بيعمل ايه"), A3);
  assert.equal(answerOf("بتعمل ايه"), A3);
  assert.equal(answerOf("انت بوت"), A3);
  assert.equal(answerOf("ايه اللي تقدر تعمله"), A3);
});

test("download: asking for the app points to /links", () => {
  assert.equal(answerOf("عايز احمل البرنامج"), A4);
  assert.equal(answerOf("ازاي انزل التطبيق"), A4);
  assert.equal(answerOf("عايز تحميل التطبيق"), A4);
  assert.equal(answerOf("فين لينك التحميل"), A4);
  assert.equal(answerOf("ازاي احمل"), A4);
  assert.equal(answerOf("عايز اثبت التطبيق"), A4);
  assert.equal(answerOf("عايز انزل الابلكيشن"), A4);
});

test("certificate: asking for the certificate points to the level-menu button", () => {
  assert.equal(answerOf("ازاي اخد الشهاده"), A5);
  assert.equal(answerOf("عايز الشهاده"), A5);
  assert.equal(answerOf("عايز اطلع الشهاده"), A5);
  assert.equal(answerOf("الشهاده بتطلع امتي"), A5);
  assert.equal(answerOf("شهاده الكورس ازاي"), A5);
  assert.equal(answerOf("عايز شهاده المستوي الاول"), A5);
});

test("keyboard: asking for the Coptic keyboard points to its button", () => {
  assert.equal(answerOf("عايز الكيبورد القبطي"), A6);
  assert.equal(answerOf("فين الكيبورد"), A6);
  assert.equal(answerOf("عايز كيبورد قبطي"), A6);
  assert.equal(answerOf("لوحة المفاتيح فين"), A6);
  assert.equal(answerOf("مسطرة المسافات فين"), A6);
  assert.equal(answerOf("ازاي افتح الكيبورد"), A6);
});

test("name writing: اكتب + name + بالقبطي points to /copticname", () => {
  assert.equal(answerOf("اكتب اسمي بالقبطي"), A7);
  assert.equal(answerOf("عايز اكتب اسمي بالقبطي"), A7);
  assert.equal(answerOf("اكتب اسم امي بالقبطي"), A7);
  assert.equal(answerOf("ازاي اكتب اسمي بالحروف القبطيه"), A7);
  assert.equal(answerOf("اكتبلي اسمي بالقبطي"), A7);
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
  assert.equal(answerOf("عايز اتعلم الترجمه"), A2);
});

test("phrase expansion: more student phrasings hit the same intents", () => {
  // Get-code: loss / forgetting / a broken code / asking for it.
  assert.equal(answerOf("الكود ضاع مني"), A1);
  assert.equal(answerOf("نسيت الكود"), A1);
  assert.equal(answerOf("الكود مش شغال"), A1);
  assert.equal(answerOf("بيقولي الكود غلط"), A1);
  assert.equal(answerOf("عايز رقمي الكودي"), A1);
  assert.equal(answerOf("عايز استلم الكود"), A1);
  // Learning: starting, being taught, wanting the lessons.
  assert.equal(answerOf("ازاي ابدأ"), A2);
  assert.equal(answerOf("منين ابدأ"), A2);
  assert.equal(answerOf("علمني قبطي"), A2);
  assert.equal(answerOf("نفسي اتعلم قبطي"), A2);
  assert.equal(answerOf("عايز الدروس"), A2);
  // Bot-info: person-or-bot, what it can do, its job.
  assert.equal(answerOf("انت بوت ولا بني آدم"), A3);
  assert.equal(answerOf("ممكن تعمل ايه"), A3);
  assert.equal(answerOf("وظيفتك ايه"), A3);
  // Download: failing to download, asking for the link.
  assert.equal(answerOf("التطبيق مش بينزل"), A4);
  assert.equal(answerOf("البرنامج مش راضي ينزل"), A4);
  assert.equal(answerOf("عايز لينك التحميل"), A4);
  // Certificate: when it comes out, finished and want it.
  assert.equal(answerOf("الشهادة بتطلع امتى"), A5);
  assert.equal(answerOf("خلصت وعايز الشهادة"), A5);
  assert.equal(answerOf("عايز شهادة المستوى الاول"), A5);
  // Keyboard: writing in Coptic (no name word) is the keyboard.
  assert.equal(answerOf("عايز اكتب بالقبطي"), A6);
  assert.equal(answerOf("ازاي اكتب قبطي"), A6);
  // Name: a possessive name + بالقبطي needs no «اكتب».
  assert.equal(answerOf("عايز اسمي بالقبطي"), A7);
  assert.equal(answerOf("اسمي بالقبطي ايه"), A7);
  assert.equal(answerOf("ترجم اسمي"), A7);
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
  assert.equal(answerOf("عايز اكتب اسمي بالقبطي"), A7);
});

test("no-match: bare single words that could be dictionary lookups pass through", () => {
  for (const word of [
    "ⲁⲃⲏⲧ", "سلام", "تعلم", "اتعلم", "دروس", "كود", "شهاده",
    "كيبورد", "نطق", "بوت", "درس", "مستوي", "hello", "water",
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
  // pointer. «يعني» questions have no «معني» framing and stay null.
  assert.deepEqual(matchFaq("معني درس"), { id: "meaningWord", word: "درس" });
  assert.deepEqual(matchFaq("معني كيبورد"), { id: "meaningWord", word: "كيبورد" });
  assert.deepEqual(matchFaq("معني شهاده"), { id: "meaningWord", word: "شهاده" });
  assert.equal(matchFaq("يعني ايه تعلم"), null);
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
  assert.equal(answerOf("عايز اعرف معنى الرقم الكودي"), A1);
  // «اعرف» without «كلمه» is not the framing: get-code still wins.
  assert.equal(answerOf("عايز اعرف الكود"), A1);
});

test("excluded: the exam-gating question gets NO answer", () => {
  assert.equal(
    matchFaq("انا دخلت اول امتحان مش راضي ادخل الامتحان الثاني"),
    null,
  );
  assert.equal(matchFaq("فين الامتحان الالكتروني"), null);
  assert.equal(matchFaq("عايز ادخل الامتحان"), null);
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
  assert.equal(idOf("ترجم السلام عليكم"), "translatePhrase");
  assert.equal(idOf("ترجم سلام"), "translateOneWord");
});

// ---------------------------------------------------------------------------
// Multilingual (English/German/French): the same questions, the same
// Arabic answers. Accented and unaccented forms both match.
// ---------------------------------------------------------------------------

test("multilingual get-code: EN/DE/FR asks point to /getcode", () => {
  for (const text of [
    "how do I get the code", "how do I get code", "I forgot my code",
    "my code is wrong", "where is my code", "the code doesn't work",
    "I lost my code", "I can't remember my code", "I need my code",
    "I didn't receive my code", "HOW DO I GET THE CODE",
  ]) assert.equal(answerOf(text), A1, text);
  for (const text of [
    "wie bekomme ich den Code", "ich habe meinen Code vergessen",
    "der Code funktioniert nicht", "wo ist mein Code",
    "ich habe meinen Code verloren", "mein Code ist falsch",
    "ich brauche meinen Code", "Wie bekomme ich den code",
  ]) assert.equal(answerOf(text), A1, text);
  for (const text of [
    "comment obtenir le code", "j'ai oublié mon code",
    "le code ne fonctionne pas", "où est mon code",
    "j'ai perdu mon code", "mon code est faux", "je veux mon code",
    "comment récupérer le code",
  ]) assert.equal(answerOf(text), A1, text);
});

test("multilingual learning: EN/DE/FR asks point to /learnhere", () => {
  for (const text of [
    "I want to learn Coptic", "how do I start", "how to learn",
    "teach me Coptic", "I want to learn", "where are the lessons",
    "I want to learn level two", "lessons for level one",
    "I don't know where to start", "I can't find the lessons",
    "how do I learn Coptic",
  ]) assert.equal(answerOf(text), A2, text);
  for (const text of [
    "ich möchte Koptisch lernen", "wie fange ich an", "Koptisch lernen",
    "wie kann ich Koptisch lernen", "ich will Koptisch lernen",
    "wo sind die Lektionen", "ich finde die Lektionen nicht",
  ]) assert.equal(answerOf(text), A2, text);
  for (const text of [
    "je veux apprendre le copte", "comment commencer", "apprendre le copte",
    "je voudrais apprendre le copte", "où sont les leçons",
    "je ne trouve pas les leçons", "je ne sais pas par où commencer",
  ]) assert.equal(answerOf(text), A2, text);
});

test("multilingual bot-info: EN/DE/FR asks point to /start", () => {
  for (const text of [
    "what can you do", "are you a bot or a person", "what do you do",
    "who are you", "what is your name", "can you help me",
    "how do I use the bot", "how does the bot work", "I am lost",
    "I don't understand", "I'm new here",
  ]) assert.equal(answerOf(text), A3, text);
  for (const text of [
    "was kannst du", "bist du ein Bot oder ein Mensch", "wer bist du",
    "wie heißt du", "kannst du mir helfen", "ich bin verloren",
    "ich verstehe nicht", "wie funktioniert der Bot",
  ]) assert.equal(answerOf(text), A3, text);
  for (const text of [
    "que peux-tu faire", "es-tu un robot ou une personne", "qui es-tu",
    "comment t'appelles-tu", "tu peux m'aider", "je suis perdu",
    "je ne comprends pas", "comment ça marche",
  ]) assert.equal(answerOf(text), A3, text);
});

test("multilingual download: EN/DE/FR asks point to /links", () => {
  for (const text of [
    "how do I download the app", "I can't download the app",
    "download link", "where is the download link",
    "how do I install the app", "the app won't download",
    "send me the link",
  ]) assert.equal(answerOf(text), A4, text);
  for (const text of [
    "wie lade ich die App herunter", "ich kann die App nicht herunterladen",
    "wo ist der Download-Link", "wo kann ich die App herunterladen",
  ]) assert.equal(answerOf(text), A4, text);
  for (const text of [
    "comment télécharger l'application", "je n'arrive pas à télécharger l'application",
    "lien de téléchargement", "où est le lien de téléchargement",
  ]) assert.equal(answerOf(text), A4, text);
});

test("multilingual certificate: EN/DE/FR asks point to the certificate", () => {
  for (const text of [
    "how do I get the certificate", "I want the certificate",
    "when do I get the certificate", "where is my certificate",
    "I finished and want the certificate",
  ]) assert.equal(answerOf(text), A5, text);
  for (const text of [
    "wie bekomme ich das Zertifikat", "ich möchte das Zertifikat",
    "wann bekomme ich das Zertifikat", "wo ist mein Zertifikat",
  ]) assert.equal(answerOf(text), A5, text);
  for (const text of [
    "comment obtenir le certificat", "je veux le certificat",
    "quand est-ce que je reçois le certificat", "où est mon certificat",
  ]) assert.equal(answerOf(text), A5, text);
});

test("multilingual keyboard: EN/DE/FR asks point to /keyboard", () => {
  for (const text of [
    "Coptic keyboard", "how do I type in Coptic", "where is the Coptic keyboard",
    "how can I write in Coptic", "I want the Coptic keyboard",
  ]) assert.equal(answerOf(text), A6, text);
  for (const text of [
    "koptische Tastatur", "wie schreibe ich auf Koptisch",
    "wie kann ich auf Koptisch schreiben",
  ]) assert.equal(answerOf(text), A6, text);
  for (const text of [
    "clavier copte", "comment écrire en copte", "je veux le clavier copte",
    "où est le clavier copte",
  ]) assert.equal(answerOf(text), A6, text);
});

test("multilingual name: EN/DE/FR asks point to /copticname", () => {
  for (const text of [
    "write my name in Coptic", "my name in Coptic",
    "how do I write my name in Coptic", "I want my name in Coptic",
  ]) assert.equal(answerOf(text), A7, text);
  for (const text of [
    "schreib meinen Namen auf Koptisch", "mein Name auf Koptisch",
    "wie schreibe ich meinen Namen auf Koptisch",
  ]) assert.equal(answerOf(text), A7, text);
  for (const text of [
    "écris mon nom en copte", "mon nom en copte",
    "comment écrire mon nom en copte",
  ]) assert.equal(answerOf(text), A7, text);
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
  assert.equal(answerOf("translate my name"), A7);
  assert.equal(answerOf("übersetze meinen Namen"), A7);
  assert.equal(answerOf("traduis mon nom"), A7);
  assert.equal(answerOf("ترجم اسم مينا"), A7);
  // …unless the other word names a thing («ترجم اسم الكتاب» → A8).
  assert.equal(answerOf("ترجم اسم الكتاب"), A8);
  // Translate-as-topic still goes to learning, in every language.
  assert.equal(answerOf("I want to learn translation"), A2);
  assert.equal(answerOf("ich möchte Übersetzung lernen"), A2);
  assert.equal(answerOf("je veux apprendre la traduction"), A2);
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

test("name-need: want/need + a name word names a PERSON → /copticname", () => {
  for (const text of [
    "محتاج اسم مينا", "عايز اسم جرجس", "عايز اسمي", "محتاج اسمي",
    "ابعتلي اسمي بالقبطي", "عايز اسمي بالقبطي", "عايز اسم مينا",
    "عايز اسم مارينا",
  ]) assert.equal(answerOf(text), A7, text);
  for (const text of [
    "I need the name Mina", "I want my name", "I need my name",
    "send me my name",
  ]) assert.equal(answerOf(text), A7, text);
  for (const text of [
    "ich brauche den Namen Mina", "ich möchte meinen Namen",
    "ich will meinen Namen",
  ]) assert.equal(answerOf(text), A7, text);
  for (const text of [
    "je veux mon nom", "j'ai besoin du nom Mina", "je voudrais mon nom",
  ]) assert.equal(answerOf(text), A7, text);
});

test("name-need guardrail: «اسم» of a THING is not a person", () => {
  // «عايز اسم الدرس» still reaches learning via «درس» — but never name.
  assert.equal(idOf("عايز اسم الدرس"), "learning");
  assert.notEqual(answerOf("عايز اسم الدرس"), A7);
  assert.equal(matchFaq("اسم الكتاب ايه"), null);
  assert.equal(matchFaq("اسم التطبيق ايه"), null);
  assert.equal(matchFaq("عايز اسم الكتاب"), null);
  assert.equal(idOf("I want the name of the lesson"), "learning");
  assert.notEqual(answerOf("I want the name of the lesson"), A7);
  assert.equal(matchFaq("der Name der Lektion"), null);
  assert.equal(matchFaq("le nom de la leçon"), null);
  assert.equal(matchFaq("I want the name of the app"), null);
  // «بوتروس» contains «بوت» as a substring — it is still a person.
  assert.equal(answerOf("عايز اسم بوتروس"), A7);
});

// ---------------------------------------------------------------------------
// Deep anticipation: dialects, code-switching, bare commands, word+«؟»,
// typos, vague phrasings, statements-as-facts, level-specific asks.
// ---------------------------------------------------------------------------

test("dialects: Levantine/Gulf/Maghrebi/MSA want/how words work", () => {
  assert.equal(answerOf("بدي أتعلم"), A2);
  assert.equal(answerOf("بدي اتعلم قبطي"), A2);
  assert.equal(answerOf("كيف أتعلم"), A2);
  assert.equal(answerOf("شلون أتعلم"), A2);
  assert.equal(answerOf("كيفاش نتعلم"), A2);
  assert.equal(answerOf("بغيت نتعلم"), A2);
  assert.equal(answerOf("ابغى اتعلم"), A2);
  assert.equal(answerOf("أريد الكود"), A1);
  assert.equal(answerOf("بدي الكود"), A1);
  assert.equal(answerOf("وين الكود"), A1);
  assert.equal(answerOf("وين الدروس"), A2);
  assert.equal(answerOf("وين الشهاده"), A5);
  assert.equal(answerOf("وين الكيبورد"), A6);
  assert.equal(answerOf("اريد الشهاده"), A5);
  assert.equal(answerOf("كيف احصل على الكود"), A1);
  assert.equal(answerOf("كيف اخذ الشهاده"), A5);
  assert.equal(answerOf("كيف انزل التطبيق"), A4);
  assert.equal(answerOf("من وين ابدا"), A2);
  assert.equal(answerOf("كيف ابدا"), A2);
});

test("code-switching: Arabic intent words + an English keyword still match", () => {
  assert.equal(answerOf("عايز اتعلم Coptic"), A2);
  assert.equal(answerOf("I want اتعلم قبطي"), A2);
  assert.equal(answerOf("الكود code"), A1);
  assert.equal(answerOf("فين ال download"), A4);
  assert.equal(answerOf("عايز ال certificate"), A5);
  assert.equal(answerOf("I want الكود"), A1);
  assert.equal(answerOf("where is الكود"), A1);
  assert.equal(answerOf("عايز ال keyboard"), A6);
  assert.equal(answerOf("I want اتعلم"), A2);
});

test("bare command names without the slash point to the command", () => {
  assert.equal(answerOf("getcode"), A1);
  assert.equal(answerOf("GetCode"), A1);
  assert.equal(answerOf("learnhere"), A2);
  assert.equal(answerOf("menu"), A2);
  assert.equal(answerOf("copticname"), A7);
  assert.equal(answerOf("links"), A4);
  assert.equal(answerOf("start"), A3);
  assert.equal(answerOf("keyboard"), A6);
  assert.equal(idOf("getcode"), "getcode");
  assert.equal(idOf("learnhere"), "learning");
});

test("word + «؟»: a bare intent word with a question mark is a question", () => {
  assert.equal(answerOf("الكود؟"), A1);
  assert.equal(answerOf("الشهادة؟"), A5);
  assert.equal(answerOf("الدروس؟"), A2);
  assert.equal(answerOf("الكيبورد؟"), A6);
  assert.equal(answerOf("التطبيق؟"), A4);
  assert.equal(answerOf("code?"), A1);
  assert.equal(answerOf("certificate?"), A5);
  assert.equal(answerOf("lessons?"), A2);
  assert.equal(answerOf("keyboard?"), A6);
  assert.equal(answerOf("app?"), A4);
  assert.equal(answerOf("الكوود؟"), A1);
  // …but a dictionary word + «؟» stays a lookup.
  assert.equal(matchFaq("سلام؟"), null);
  assert.equal(matchFaq("نعمه؟"), null);
  assert.equal(matchFaq("grace?"), null);
});

test("typos and missing spaces: the second-chance pass still understands", () => {
  assert.equal(answerOf("عايز الكوود"), A1);
  assert.equal(answerOf("الكوود مش شغال"), A1);
  assert.equal(answerOf("عايزاتعلم"), A2);
  assert.equal(answerOf("عايز اتعلمم قبطي"), A2);
  assert.equal(answerOf("عايز الشهادهه"), A5);
  assert.equal(answerOf("فينن الكود"), A1);
  // …but a bare typo'd word alone is still a dictionary lookup.
  assert.equal(matchFaq("الكوود"), null);
  assert.equal(matchFaq("اتعلمم"), null);
  assert.equal(matchFaq("نعمه"), null);
});

test("vague and indirect phrasings land on the closest intent", () => {
  assert.equal(answerOf("مش عارف أبدأ منين"), A2);
  assert.equal(answerOf("أنا جديد ومش عارف أعمل إيه"), A3);
  assert.equal(answerOf("ممكن تساعدني"), A3);
  assert.equal(answerOf("أنا تايه"), A3);
  assert.equal(answerOf("مش فاهم حاجة"), A3);
  assert.equal(answerOf("مش فاهم حاجه"), A3);
  assert.equal(answerOf("I am lost"), A3);
  assert.equal(answerOf("I don't understand"), A3);
  assert.equal(answerOf("I'm new here"), A3);
  assert.equal(answerOf("I don't know what to do"), A3);
  assert.equal(answerOf("I don't know where to start"), A2);
  assert.equal(answerOf("ich bin verloren"), A3);
  assert.equal(answerOf("ich verstehe nicht"), A3);
  assert.equal(answerOf("je suis perdu"), A3);
  assert.equal(answerOf("je ne comprends pas"), A3);
  assert.equal(answerOf("je ne sais pas par où commencer"), A2);
  assert.equal(answerOf("ازاي استخدم البوت"), A3);
  assert.equal(answerOf("how do I use the bot"), A3);
});

test("statements phrased as facts match the underlying intent", () => {
  assert.equal(answerOf("الكود مش راضي يطلع"), A1);
  assert.equal(answerOf("الكود مش واصلني"), A1);
  assert.equal(answerOf("ناسي الكود"), A1);
  assert.equal(answerOf("مش عارف الكود بتاعي"), A1);
  assert.equal(answerOf("الشهادة لسه مطلعتش"), A5);
  assert.equal(answerOf("الشهاده موصلتش"), A5);
  assert.equal(answerOf("التطبيق مش بينزل عندي"), A4);
  assert.equal(answerOf("حملت التطبيق ومش شغال"), A4);
  assert.equal(answerOf("نزلت البرنامج ومش بيفتح"), A4);
  assert.equal(answerOf("مش لاقي الدروس"), A2);
  assert.equal(answerOf("the app won't download"), A4);
  assert.equal(answerOf("my code doesn't work"), A1);
  assert.equal(answerOf("I forgot my code"), A1);
  assert.equal(answerOf("the bot is not working"), null);
});

test("level-specific asks point to learning", () => {
  assert.equal(answerOf("عايز اتعلم المستوى التاني"), A2);
  assert.equal(answerOf("دروس المستوى الأول فين"), A2);
  assert.equal(answerOf("عايز دروس المستوى الثاني"), A2);
  assert.equal(answerOf("I want to learn level two"), A2);
  assert.equal(answerOf("lessons for level one"), A2);
  assert.equal(answerOf("the first lesson"), A2);
});

test("no-match: bare English/German/French words stay dictionary lookups", () => {
  for (const word of ["grace", "Liebe", "amour", "love", "code", "lesson", "bot"]) {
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

test("worker: an FAQ question gets the pointer as plain text, no dictionary search", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9101;
  const response = await worker.fetch(updateRequest({
    message: { message_id: 1, text: "عايز الرقم الكودي", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  assert.equal(response.status, 200);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1, "the bot must reply to the user");
  assert.equal(toUser[0].payload.text, A1);
  assert.equal(toUser[0].payload.reply_markup, undefined, "FAQ replies are plain text, no buttons");
  assert.ok(
    !toUser.some((c) => String(c.payload.text ?? "").includes("<b>الكلمة:</b>")),
    "no dictionary card must be sent for an FAQ question",
  );
});

test("worker: an English FAQ question gets the pointer as plain text", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9116;
  const response = await worker.fetch(updateRequest({
    message: { message_id: 1, text: "how do I get the code", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  assert.equal(response.status, 200);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1, "the bot must reply to the user");
  assert.equal(toUser[0].payload.text, A1);
  assert.equal(toUser[0].payload.reply_markup, undefined, "FAQ replies are plain text, no buttons");
});

test("worker: «محتاج اسم مينا» gets the /copticname pointer", async () => {
  const calls = [];
  fakeTelegramApi(calls);
  const chatId = 9117;
  await worker.fetch(updateRequest({
    message: { message_id: 1, text: "محتاج اسم مينا", chat: { id: chatId, type: "private" }, from: { id: chatId, first_name: "Test" }, date: 1 },
  }), env);
  const toUser = sendMessagesTo(calls, chatId);
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, A7);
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

test("worker: the first-time name gate runs BEFORE the FAQ match", async () => {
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
  assert.ok(toUser.length >= 1);
  assert.equal(toUser[0].payload.text, "الرجاء إدخال اسمك صحيحاً بالحروف فقط بدون رموز ولا أرقام.");
  assert.ok(!toUser.some((c) => c.payload.text === A5), "the FAQ answer must not fire while the name gate is open");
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
  assert.ok(!toUser.some((c) => c.payload.text === A1), "the FAQ answer must not fire inside a /copticname session");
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
