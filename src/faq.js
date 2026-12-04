// FAQ auto-answer — Telegram only (4 Dec 2026, user order).
//
// A student's question about a specific thing gets a POINTER: which
// command/button reaches it. The answers below are the user's approved
// wording — apply AS-IS, do not reword.
//
// /translate stays CLOSED to students: this module never opens it and
// never points anyone to it. A request to translate a PHRASE (2+ content
// words) gets A8 («الخاصية دي غير متاحة»); translating ONE word is the
// dictionary, so matchFaq() returns null and the normal search runs.
//
// The exam-gating question («انا دخلت اول امتحان مش راضي ادخل الامتحان
// الثاني») is EXCLUDED on purpose: no intent triggers on «امتحان», so it
// falls through to the normal dictionary search untouched.
//
// Matching is SEMANTIC, not literal: Arabic is normalized (alef variants
// → ا, ة → ه, ى → ي, ؤ → و, ئ → ي, diacritics/tatweel/punctuation
// stripped) and intents match on whole words/phrases, so spelling
// mistakes and paraphrases with the same meaning are accepted.
//
// Guardrails (all in matchFaq):
// - commands (/...) and exact reply-keyboard button taps never match;
// - a bare single word never matches (it could be a dictionary lookup) —
//   except a bare «ترجم», which is a request with 0 content words → A8;
// - «معني»/«يعني» block single-word triggers (e.g. «معني درس» stays a
//   dictionary lookup); multi-word feature phrases («رقم كودي»، «قواعد
//   نطق» …) still match, because they name a feature, not a headword;
// - «كلمه» blocks the bare «نطق» trigger («ايه نطق كلمه X» asks how one
//   specific word sounds — that is the dictionary, not the lessons).
//
// Check order: translate first (it can return null early for one word),
// then getcode, certificate, learning, botinfo, download, keyboard, name.
// Certificate precedes learning on purpose: «عايز شهاده المستوي الاول»
// is a certificate ask that also contains the level phrase «المستوي
// الاول» — the certificate (the object of the sentence) wins.
// Wiring (src/index.js, handleUpdate): after the first-time name gate and
// after every open session (cert / get-code / copticname / translate /
// quiz …), before the dictionary search. Menu-button taps and commands
// are consumed earlier in handleUpdate, so they never reach matchFaq.

export const FAQ_ANSWERS = {
  getcode: "للحصول على الرقم الكودي اضغط على /getcode واتبع الخطوات",
  learning: "اضغط على /learnhere واختار المستوى الأول — 17 درس، والتاني 10 دروس",
  botinfo: "اضغط على /start وهتلاقي كل اللي البوت بيعمله",
  download: "اضغط على /links وهتلاقي روابط التحميل لكل الأجهزة",
  certificate: "من قائمة المستوى اضغط على زر الشهادة واكتب الرقم الكودي",
  keyboard: "اضغط على زر ⌨️ الكيبورد القبطي في القائمة",
  name: "اضغط على /copticname واكتب الاسم",
  translatePhrase: "الخاصية دي غير متاحة",
};

// Exact reply-keyboard tap texts (defense in depth — handleUpdate consumes
// these before the FAQ point, but the matcher must never answer them).
const TAP_LABELS = new Set([
  "⌨️ الكيبورد القبطي",
  "📞 تواصل مع الإدارة",
  "🎲 كلمة عشوائية",
  "🔙 رجوع",
  "🏠 الرئيسية",
  "⏮ السابق",
  "التالي ⏭",
  "🎙 اختبار الشفوي",
]);

const FOLD_MAP = {
  "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا",
  "ة": "ه", "ى": "ي", "ؤ": "و", "ئ": "ي",
};

// Arabic diacritics, tatweel, combining marks.
const MARKS = /[\u0300-\u036f\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed\u0640]/gu;

export function normalizeFaqText(value) {
  const text = String(value ?? "").normalize("NFKC").toLowerCase();
  let out = "";
  for (const char of text) out += FOLD_MAP[char] ?? char;
  return out
    .replace(MARKS, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

const tokensOf = (normalized) => (normalized ? normalized.split(" ") : []);

// A trigger word matches a token with an optional Arabic prefix
// (ال / بال / لل / ب / ل): «الرقم» matches «رقم», «بالقبطي» matches «قبطي».
const PREFIXES = ["ال", "بال", "لل", "ب", "ل"];
const matchesWord = (token, word) =>
  token === word || PREFIXES.some((prefix) => token === prefix + word);
const hasWord = (tokens, words) =>
  tokens.some((token) => words.some((word) => matchesWord(token, word)));
const hasPhrase = (tokens, phrase) => {
  const words = phrase.split(" ");
  if (words.length > tokens.length) return false;
  for (let i = 0; i + words.length <= tokens.length; i += 1) {
    if (words.every((word, j) => matchesWord(tokens[i + j], word))) return true;
  }
  return false;
};
const hasAnyPhrase = (tokens, phrases) => phrases.some((phrase) => hasPhrase(tokens, phrase));

// «معني كلمه X» / «يعني ايه X» asks what a word means — dictionary, not FAQ.
const isDictionaryQuestion = (tokens) => hasWord(tokens, ["معني", "يعني"]);

// Question/intent context words shared by several intents.
const WANT = ["عايز", "عايزه", "عاوز", "عاوزه", "عايزين", "عاوزين"];
const HOW = ["ازاي", "فين", "ايه", "ممكن"];

// ---------------------------------------------------------------------------
// Translate (intent 8/9): «ترجم» + content words. Content = words excluding
// the translate word itself, language words, filler words and meta words
// («جمله»/«كلمه» name the thing to translate, they are not the thing).
// 0 content words → A8; exactly 1 → null (dictionary search); 2+ → A8.
// ---------------------------------------------------------------------------
const isTranslateWord = (token) => {
  const stripped = token.replace(/^ال/u, "").replace(/^[هبي]/u, "");
  return stripped.startsWith("ترجم") || stripped.startsWith("اترجم") || stripped === "مترجم";
};
const isTranslateNoun = (token) => {
  const stripped = token.replace(/^ال/u, "");
  return stripped === "ترجمه";
};
const LANGUAGE_WORDS = new Set([
  "عربي", "عربيه", "انجليزي", "انجليزيه", "فرنسي", "فرنسيه", "فرنساوي",
  "الماني", "المانيه", "قبطي", "قبطيه", "يوناني", "لغه",
]);
const stripLanguagePrefixes = (token) =>
  token.replace(/^(بال|لل|ال)/u, "").replace(/^[بل]/u, "");
const isLanguageWord = (token) => LANGUAGE_WORDS.has(stripLanguagePrefixes(token));
const TRANSLATE_FILLER = new Set([
  "من", "الي", "الى", "في", "على", "علي", "او", "ايه", "ده", "دي", "دا",
  "جمله", "جمل", "كلمه", "كلام", "نص", "عباره", "عبارات",
]);
// Filler words may carry an ال/بال/لل prefix («الجمله» is still «جمله»).
const isFillerWord = (token) =>
  TRANSLATE_FILLER.has(token) || TRANSLATE_FILLER.has(stripLanguagePrefixes(token));

// ---------------------------------------------------------------------------
// Intent triggers (all words/phrases in normalized form).
// ---------------------------------------------------------------------------
const GETCODE_PHRASES = ["رقم كودي", "get code", "الكود الخاص", "رقمي الكودي"];
const GETCODE_WORDS = ["كود", "كودي", "getcode"];
const GETCODE_CONTEXT = [
  ...WANT, ...HOW, "احصل", "ينفع", "غلط", "اجيب", "اطلع", "استلم", "اخد",
  "ضاع", "نسيت", "مش", "شغال", "اعمل", "افتح",
];

const LEARNING_PHRASES = [
  "قواعد نطق", "نطق حرف", "نطق الحروف", "نطق الحرف",
  "تعليم القراءه", "تعلم القراءه", "اتعلم القراءه",
  "تعلم اللغه", "اتعلم اللغه", "تعليم اللغه",
  "اتعلم قبطي", "تعلم قبطي", "تعليم قبطي",
  "دروس المستوي", "المستوي الاول", "المستوي الثاني", "المستوي التاني",
];
const LEARNING_WORDS = [
  "اتعلم", "تعلم", "تعليم", "دروس", "مستويات", "مستوي", "درس", "نطق",
  "انطق", "قراءه",
];
const LEARNING_CONTEXT = [
  ...WANT, ...HOW, "ازاي", "ابدا", "ادخل", "افتح", "نفسي", "ابتدي",
  "قبطي", "اللغه", "لغه", "انا", "اول", "الاول", "التاني", "الثاني",
  "حرف", "الحروف", "قواعد",
];

const BOTINFO_PHRASES = [
  "بوت ولا شخص", "بوت ولا انسان", "تساعدني في ايه", "تقدر تساعدني",
  "تساعدني بايه", "وظائف البوت", "وظايف البوت", "مهام البوت",
  "البوت بيعمل ايه", "انت بتعمل ايه", "بتعمل ايه", "اسمك ايه",
  "ايه اسمك", "انت اسمك ايه", "انت مين", "مين انت", "تعرف تعمل ايه",
  "امكانيات البوت", "مميزات البوت", "ايه اللي تقدر تعمله", "انت بوت",
];
const BOTINFO_WORDS = ["بوت"];
const BOTINFO_CONTEXT = [
  "ولا", "شخص", "انسان", "ايه", "اسمك", "مين", "بتعمل", "تعمل",
  "وظائف", "وظايف", "تقدر", "تساعد", "ساعد", "ممكن", "انت",
  "امكانيات", "مميزات", "خدمات", "بيعمل",
];

const DOWNLOAD_PHRASES = [
  "احمل البرنامج", "احمل التطبيق", "انزل التطبيق", "انزل البرنامج",
  "تحميل التطبيق", "تحميل البرنامج", "حمل التطبيق",
  "تثبيت التطبيق", "تثبيت البرنامج", "انزل الابلكيشن",
  "تحميل الابلكيشن", "تحميل الابليكيشن", "انزل الابليكيشن",
  "لينك التحميل", "رابط التحميل", "رابط التطبيق", "لينك التطبيق",
];
const DOWNLOAD_VERBS = ["تحميل", "احمل", "انزل", "حمل", "نزل", "تثبيت", "تنزيل", "اثبت", "ثبت", "download"];
const DOWNLOAD_NOUNS = ["تطبيق", "برنامج", "ابلكيشن", "ابليكيشن", "app"];
const DOWNLOAD_CONTEXT = ["منين", "فين", "ازاي", "لينك", "رابط", "عايز", "اعمل"];

const CERTIFICATE_PHRASES = [
  "اخد الشهاده", "اخذ الشهاده", "اطلع الشهاده", "ازاي اخد الشهاده",
  "عايز الشهاده", "استلم الشهاده", "الشهاده بتطلع", "اطلع شهاده", "اخد شهاده",
];
const CERTIFICATE_WORDS = ["شهاده"];
const CERTIFICATE_CONTEXT = [
  "اخد", "اخذ", "عايز", "عايزه", "عاوز", "ازاي", "كورس", "اطلع",
  "اجيب", "فين", "امتي", "امتى", "استلم", "احصل", "ممكن", "ايه",
  "بتطلع", "بتتاخد", "اخدها", "اطلعها", "بتاعتي", "بتاعي", "المستوي", "مستوي",
];

const KEYBOARD_PHRASES = ["لوحه المفاتيح", "مسطره المسافات", "كيبورد قبطي"];
const KEYBOARD_WORDS = ["كيبورد", "مفاتيح"];
const KEYBOARD_CONTEXT = [
  ...WANT, ...HOW, "افتح", "اظهر", "اضغط", "زر", "زرار", "القبطي",
  "قبطي", "اكتب", "الكتابه", "كتابه", "لوحه", "مفاتيح", "مسطره", "مسافات",
];

const NAME_VERBS = ["اكتب", "اكتبلي", "اكتبي", "كتابه"];
const NAME_WORDS = [
  "اسم", "اسمي", "اسماء", "امي", "ابي", "ابويا", "اخويا", "اختي",
  "اسمه", "اسمها", "اسمك",
];
const NAME_COPTIC_WORDS = ["قبطي", "قبطيه", "حروف"];

// A word+context match: the trigger word plus an intent context word.
// «معني»/«يعني» block it (dictionary question about that word).
const wordContextMatch = (tokens, words, context) =>
  hasWord(tokens, words) && hasWord(tokens, context) && !isDictionaryQuestion(tokens);

export function matchFaq(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  if (raw.startsWith("/")) return null;
  if (TAP_LABELS.has(raw)) return null;

  const normalized = normalizeFaqText(raw);
  const tokens = tokensOf(normalized);
  if (!tokens.length) return null;

  // --- Translate first: it can return null early (one word → dictionary).
  const translateWords = tokens.filter(isTranslateWord);
  if (translateWords.length > 0) {
    // «عايز اتعلم الترجمه»: «ترجمه» here is the TOPIC (translation as a
    // subject), not a request to translate — let the learning intent win.
    const nounOnly = translateWords.every(isTranslateNoun);
    if (!(nounOnly && hasWord(tokens, LEARNING_WORDS))) {
      const content = tokens.filter(
        (token) =>
          !isTranslateWord(token) && !isLanguageWord(token) && !isFillerWord(token),
      );
      if (content.length !== 1) {
        return { id: "translatePhrase", answer: FAQ_ANSWERS.translatePhrase };
      }
      return null;
    }
  }

  // Guardrail: a bare single word could be a dictionary lookup.
  if (tokens.length < 2) return null;

  // --- 1. get-code ---
  if (
    hasAnyPhrase(tokens, GETCODE_PHRASES) ||
    wordContextMatch(tokens, GETCODE_WORDS, GETCODE_CONTEXT)
  ) {
    return { id: "getcode", answer: FAQ_ANSWERS.getcode };
  }

  // --- 2. certificate (before learning: see the order note above) ---
  if (
    hasAnyPhrase(tokens, CERTIFICATE_PHRASES) ||
    wordContextMatch(tokens, CERTIFICATE_WORDS, CERTIFICATE_CONTEXT)
  ) {
    return { id: "certificate", answer: FAQ_ANSWERS.certificate };
  }

  // --- 3. learning / levels / pronunciation rules ---
  if (
    hasAnyPhrase(tokens, LEARNING_PHRASES) ||
    (wordContextMatch(tokens, LEARNING_WORDS, LEARNING_CONTEXT) &&
      !(hasWord(tokens, ["نطق", "انطق"]) && hasWord(tokens, ["كلمه"])))
  ) {
    return { id: "learning", answer: FAQ_ANSWERS.learning };
  }

  // --- 4. what can the bot do / is it a bot or a person / its name ---
  if (
    hasAnyPhrase(tokens, BOTINFO_PHRASES) ||
    wordContextMatch(tokens, BOTINFO_WORDS, BOTINFO_CONTEXT) ||
    (hasWord(tokens, ["اسمك"]) && hasWord(tokens, ["ايه"]) && !isDictionaryQuestion(tokens))
  ) {
    return { id: "botinfo", answer: FAQ_ANSWERS.botinfo };
  }

  // --- 5. app download ---
  if (
    hasAnyPhrase(tokens, DOWNLOAD_PHRASES) ||
    (hasWord(tokens, DOWNLOAD_VERBS) && hasWord(tokens, DOWNLOAD_NOUNS)) ||
    (hasWord(tokens, ["احمل", "انزل", "حمل", "download"]) &&
      hasWord(tokens, DOWNLOAD_CONTEXT) &&
      !isDictionaryQuestion(tokens)) ||
    (hasWord(tokens, ["لينك", "رابط"]) &&
      hasWord(tokens, ["تحميل", "تطبيق", "برنامج", "app"]))
  ) {
    return { id: "download", answer: FAQ_ANSWERS.download };
  }

  // --- 6. Coptic keyboard ---
  if (
    hasAnyPhrase(tokens, KEYBOARD_PHRASES) ||
    wordContextMatch(tokens, KEYBOARD_WORDS, KEYBOARD_CONTEXT)
  ) {
    return { id: "keyboard", answer: FAQ_ANSWERS.keyboard };
  }

  // --- 7. write my name in Coptic ---
  if (
    hasWord(tokens, NAME_VERBS) &&
    hasWord(tokens, NAME_WORDS) &&
    hasWord(tokens, NAME_COPTIC_WORDS)
  ) {
    return { id: "name", answer: FAQ_ANSWERS.name };
  }

  return null;
}
