// FAQ direct entry — Telegram only (4 Dec 2026, user order).
//
// A student's question about a specific thing takes him DIRECTLY into
// it — never «اكتب الأمر /X». The matcher (matchFaq) still detects ALL
// intents built so far (Arabic + EN/DE/FR + typos + dialects +
// code-switching + name-need + meaning + translate); the CALLER
// (src/index.js, handleUpdate) enters the flow instead of sending a
// pointer:
// - getcode → beginGetCodeFlow (phone step; registry hit greets at once)
// - certificate → level choice by number, then the existing cert flow
// - learning → level choice by number, then that level's lesson menu
// - oralQuiz → the SAME level choice as learning (faqLearnLevel), then
//   that level's lesson menu (the oral quiz lives inside the lessons)
// - electronicExam → the SAME level choice as learning (faqLearnLevel),
//   then that level's lesson menu (the electronic exam lives inside
//   the lessons)
// - codeError → the exact reply «تواصل مع المسؤول لحل مشكلتك» +
//   https://telegram.me/Abraam55 (user 4 Dec ~07:15, verbatim link,
//   Telegram only — Messenger gets the facebook.com/ebram55 link and
//   WhatsApp the wa.me link instead; those live in their own bots)
// - name → the Coptic name itself (copticNameReply); no name in the
//   message → the registered name, else ask for the name directly
// - botinfo → the MAIN MENU itself (sendWelcome + buildCommandsHelpText)
// - download → the /links LINKS LIST (12 links, no announcement text)
// - keyboard → the Coptic keyboard composer itself
// - translatePhrase → «الخاصية دي غير متاحة» (already a direct answer)
// - translateOneWord / meaningWord → the dictionary search for the word
// - pronounceAny → «نعم، قم بكتابة أي كلمة للبحث» (a pronounce verb +
//   an "any" marker + the word "word", with NO specific word named —
//   «انطقلي اي كلمه», «pronounce any word»; any extra content word
//   blocks it, so «انطقلي اي كلمه سلام» and «ايه نطق كلمه سلام» stay
//   dictionary searches)
// - donate → DONATE_TEXT itself (InstaPay + Ko-fi + Grey bank transfer,
//   10 Dec 2026): «تبرع», «عايز اتبرع», «ادعم القاموس», «donate»,
//   «i want to donate», «support the dictionary» and their variants.
//   A bare «تبرع» / «التبرع» / «donate» triggers too (exact whole-token
//   check before the single-word guardrail); a dictionary question
//   about donating («معني تبرع») still searches the word, via the
//   meaning extraction that runs first.
//
// RULE (user 4 Dec ~06:02): there is NO pressing — no «اضغط» in ANY
// user-facing FAQ text, and no «اكتب الأمر» in any FAQ response anymore.
//
// THE SLASH RULE (user 4 Dec ~06:30): a command only counts WITH its
// leading «/». A bare command name typed without the slash («start»,
// «links», «getcode», «learnhere», «copticname», «keyboard», «menu»)
// is a dictionary word («start» IS in the dictionary) and must fall
// through to the dictionary search — it matches NO intent, not even
// through the typo fallback («getcode» holds both «code» and «get» as
// substrings). Natural-language questions («عايز الكود») never needed
// a slash and are unaffected.
//
// The matcher understands the same questions in Arabic (Egyptian + the
// main dialects: Levantine بدي/وين، Gulf ابغى/شلون، Maghrebi بغيت/
// كيفاش/نبغي, MSA اريد/كيف), English, German and French — the answers
// stay in Arabic, only the TRIGGERS are multilingual. Latin input is
// case-insensitive and accent-folded (NFKD + ß→ss), so «télécharger»
// and «telecharger» both match. Mixed Arabic+English messages match
// too, because matching is token-based («عايز اتعلم Coptic»).
//
// A second-chance pass (matchFallback) catches typos and missing spaces:
// repeated letters are squeezed («الكوود» → «الكود») and the message is
// re-checked with spaces removed («عايزاتعلم»). It only re-runs the
// INTENT checks, never translate/meaning extraction — a typo'd
// dictionary word stays a dictionary word.
//
// /translate stays CLOSED to students: this module never opens it and
// never points anyone to it. A request to translate a PHRASE (2+ content
// words) gets A8 («الخاصية دي غير متاحة»); translating ONE word is the
// dictionary, so matchFaq() returns { id: "translateOneWord", word } and
// the caller searches THAT word («ترجم سلام» searches «سلام» — searching
// the raw phrase would return nothing). No FAQ answer is ever sent for
// this intent. Same pattern for «معنى كلمة X»: matchFaq() returns
// { id: "meaningWord", word } and the caller searches X
// («عايز اعرف معنى كلمة نعمة» searches «نعمة»).
//
// The exam-gating question («انا دخلت اول امتحان مش راضي ادخل الامتحان
// الثاني») is EXCLUDED on purpose: the electronic-exam intent needs a
// want/verb word (عايز/امتحن/احل …) next to the exam word, and the
// gating question has none («ادخل»/«اول»/«الثاني» are deliberately NOT
// exam-context words) — so it falls through to the normal dictionary
// search untouched. The FINAL exam is excluded the same way:
// «الامتحان النهائي» / «final exam» never matches electronicExam (it
// has its own flow, not the learning entry) and falls through unmatched.
//
// A code ERROR in the exam («الكود غلط في الامتحان», «the code is
// wrong») is its own intent (codeError, checked BEFORE get-code): an
// error word (خطا/غلط/مرفوض/wrong/invalid/error/falsch/Fehler/
// incorrect/erreur) + a code word → the admin-contact reply. Without
// an error word («عايز الرقم الكودي», «الكود ضاع مني», «نسيت الكود»,
// «الكود مش شغال», «the code doesn't work») it stays get-code.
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
// - bare command names («start», «links», «getcode» …) never match —
//   the slash rule above;
// - a bare intent word + «؟»/«?» («الكود؟», «code?») is a question
//   about that thing, not a lookup — but only the closed list in
//   QUESTION_WORDS («سلام؟» stays a lookup);
// - «معني»/«يعني» block single-word triggers (e.g. «معني درس» stays a
//   dictionary lookup); multi-word feature phrases («رقم كودي»، «قواعد
//   نطق» …) still match, because they name a feature, not a headword);
// - «كلمه» blocks the bare «نطق» trigger («ايه نطق كلمه X» asks how one
//   specific word sounds — that is the dictionary, not the lessons).
//
// Check order: word+«؟» first, then the slash-rule blocklist, then
// translate (it returns the word for one word), then meaning extraction,
// then codeError (before get-code: an error word + a code word beats
// the plain code ask), getcode, certificate, oralQuiz, electronicExam
// (oral before electronic: «عايز أمتحن شفوي» is the oral quiz, not the
// electronic exam; both before learning), pronounceAny (before
// learning: «انطقلي اي كلمه» is a pronounce ask, not the
// pronunciation-rules lesson), learning, botinfo, download, donate,
// keyboard, name, then the typo/missing-space fallback. Certificate
// precedes learning on purpose: «عايز شهاده المستوي الاول» is a
// certificate ask that also contains the level phrase «المستوي الاول» —
// the certificate (the object of the sentence) wins.
// Wiring (src/index.js, handleUpdate): after the first-time name gate and
// after every open session (cert / get-code / copticname / translate /
// quiz …), before the dictionary search. Menu-button taps and commands
// are consumed earlier in handleUpdate, so they never reach matchFaq.

// Donate (10 Dec 2026): the exact text, verbatim as the user wrote
// it — 925 characters (code points), one message. No trailing newline:
// the template closes right after the last character.
export const DONATE_TEXT = `💝 تبرع لدعم القاموس
دعمك بيساعدنا نكمل: السيرفرات، تسجيل النطق، وتطبيقات الموبايل.

🇪🇬 من مصر — إنستاباي:
https://ipn.eg/S/ebramtelda/instapay/4NHiYo

🌍 من خارج مصر — Ko-fi (بطاقة أو PayPal):
https://ko-fi.com/coptic_dictionary/tip

🏦 أو تحويل بنكي (Grey):

💵 دولار (USD)
الاسم: Abram Merzik fangary Khalil
رقم الحساب: 213669706217
البنك: Lead
توجيه ACH: 101019644
توجيه الحوالة: 101019644
نوع الحساب: Checking
عنوان البنك: 1801 Main St., Kansas City, MO 64108

💷 باوند (GBP)
الاسم: Abram Merzik fangary Khalil
رقم الحساب: 69450916
البنك: Clear Junction Limited
رمز الفرز: 04-13-07
عنوان البنك: 4th Floor Imperial House, 15 Kingsway, London, United Kingdom, WC2B 6UN

💶 يورو (EUR)
الاسم: Abram Merzik fangary Khalil
رقم الحساب: 69450916
البنك: Clear Junction Limited
رمز الفرز: 04-13-07
SWIFT / BIC: CLJUGB21XXX
IBAN: GB55CLJU04130769450916
عنوان البنك: 4th Floor Imperial House, 15 Kingsway, London, United Kingdom, WC2B 6UN`;

export const FAQ_ANSWERS = {
  translatePhrase: "الخاصية دي غير متاحة",
  // Donate (10 Dec 2026): the exact text, verbatim as the user wrote
  // it — InstaPay (Egypt) + Ko-fi (abroad) + Grey bank transfer
  // (USD/GBP/EUR). 925 characters (code points), one message, plain
  // text, no media, no buttons. Shared by the FAQ intent and the
  // /donate command (src/index.js sendDonate) — one canonical copy.
  donate: DONATE_TEXT,
  // Code error in the exam (user 4 Dec ~07:09, link added ~07:15): his
  // exact words, then the link VERBATIM on the next line. Telegram gets
  // https://telegram.me/Abraam55 — the facebook.com/ebram55 link is
  // MESSENGER ONLY and the wa.me link WHATSAPP ONLY; neither may ever
  // appear in this bot (user 4 Dec ~07:12, superseded ~07:15 for the
  // Telegram link itself). No «اضغط», no «اكتب الأمر», no additions.
  codeError: "تواصل مع المسؤول لحل مشكلتك\nhttps://telegram.me/Abraam55",
  // Pronounce ANY word, no word named (10 Dec 2026): the exact reply —
  // nothing else, no «اضغط», no pointer.
  pronounceAny: "نعم، قم بكتابة أي كلمة للبحث",
};

// Level choice by number (certificate + learning direct entry): the user
// answers 1 or 2 and the caller enters that level's flow. No «اضغط»,
// no «اكتب الأمر» — the number itself is the choice.
export const FAQ_CERT_LEVEL_TEXT =
  "اختار المستوى للشهادة:\n1 — المستوى الأول\n2 — المستوى الثاني";
export const FAQ_LEARN_LEVEL_TEXT =
  "اختار المستوى:\n1 — المستوى الأول\n2 — المستوى الثاني";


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

// Latin letters NFKD does not decompose (ß has no decomposition;
// ø/đ/ł are single codepoints): fold them by hand.
const LATIN_FOLD = {
  "ß": "ss", "ø": "o", "đ": "d", "ł": "l", "æ": "ae", "œ": "oe",
};

export function normalizeFaqText(value) {
  // NFKD (not NFKC): it splits accented Latin letters into base +
  // combining mark (é → e + ´), and the MARKS strip below drops the
  // mark — so «télécharger» and «telecharger» normalize the same.
  // Arabic is unaffected: its combining marks are stripped the same way.
  const text = String(value ?? "").normalize("NFKD").toLowerCase();
  let out = "";
  for (const char of text) out += FOLD_MAP[char] ?? LATIN_FOLD[char] ?? char;
  return out
    .replace(MARKS, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

// Collapse runs of a repeated letter («الكوود» → «الكود»): the typo
// second-chance pass (matchFallback) squeezes both the message and the
// trigger words, so a doubled letter on either side still matches.
const squeeze = (value) => String(value).replace(/(.)\1+/gu, "$1");

const tokensOf = (normalized) => (normalized ? normalized.split(" ") : []);

// A trigger word matches a token with an optional Arabic prefix
// (ال / بال / لل / ب / ل): «الرقم» matches «رقم», «بالقبطي» matches «قبطي».
// A leading و clitic is stripped first: «وعايز» matches «عايز»,
// «والكود» matches «كود» («خلصت وعايز الشهادة»).
const PREFIXES = ["ال", "بال", "لل", "ب", "ل"];
const matchesWord = (token, word) =>
  token === word ||
  PREFIXES.some((prefix) => token === prefix + word) ||
  (token.startsWith("و") &&
    (token.slice(1) === word ||
      PREFIXES.some((prefix) => token.slice(1) === prefix + word)));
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

// «معني كلمه X» / «يعني ايه X» / «what does X mean» asks what a word
// means — dictionary, not FAQ. The Latin markers block word+context
// matches the same way «معني»/«يعني» do («what does learn mean» must
// not hit the learning intent).
const isDictionaryQuestion = (tokens) =>
  hasWord(tokens, ["معني", "يعني"]) ||
  hasWord(tokens, MEANING_MARKERS_LATIN) ||
  (hasWord(tokens, ["veut"]) && hasWord(tokens, ["dire"]));

// Question/intent context words shared by several intents. Arabic covers
// Egyptian + the main dialects (Levantine بدي/وين، Gulf ابغى/شلون،
// Maghrebi بغيت/كيفاش/نبغي) and MSA (اريد/كيف/احتاج); Latin covers
// English/German/French. A context word alone never matches — it only
// fires together with an intent word.
const WANT = [
  "عايز", "عايزه", "عاوز", "عاوزه", "عايزين", "عاوزين",
  "بدي", "اريد", "ابغى", "ابغي", "بغيت", "نبغي", "ابي", "احتاج", "اود",
  "want", "wants", "need", "needs", "would", "like", "gimme",
  "mochte", "will", "brauche", "brauchst", "brauchen",
  "veux", "veut", "voudrais", "besoin",
];
const HOW = [
  "ازاي", "فين", "ايه", "ممكن",
  "كيف", "شلون", "اشلون", "كيفاش", "وين",
  "how", "where", "when", "why", "what",
  "wie", "wo", "wann", "was",
  "comment", "ou", "quand", "pourquoi", "que", "quoi",
];

// ---------------------------------------------------------------------------
// Translate (intent 8/9): «ترجم» + content words. Content = words excluding
// the translate word itself, language words, filler words and meta words
// («جمله»/«كلمه» name the thing to translate, they are not the thing).
// 0 content words → A8; exactly 1 → translateOneWord (the word itself
// is searched); 2+ → A8.
// ---------------------------------------------------------------------------
const isTranslateWord = (token) => {
  const stripped = token.replace(/^ال/u, "").replace(/^[هبي]/u, "");
  if (
    stripped.startsWith("ترجم") ||
    stripped.startsWith("اترجم") ||
    stripped.startsWith("تترجم") ||
    stripped.startsWith("يترجم") ||
    stripped === "مترجم"
  ) return true;
  // Latin (folded): translate/translates/translation,
  // übersetzen/übersetze, traduire/traduis/traduction.
  return (
    token.startsWith("translat") ||
    token.startsWith("ubersetz") ||
    token.startsWith("tradui") ||
    token.startsWith("traduc")
  );
};
const isTranslateNoun = (token) => {
  const stripped = token.replace(/^ال/u, "");
  if (stripped === "ترجمه") return true;
  return token === "translation" || token === "ubersetzung" || token === "traduction";
};
const LANGUAGE_WORDS = new Set([
  "عربي", "عربيه", "انجليزي", "انجليزيه", "فرنسي", "فرنسيه", "فرنساوي",
  "الماني", "المانيه", "قبطي", "قبطيه", "يوناني", "لغه",
  "english", "french", "german", "arabic", "coptic", "greek", "language",
  "englisch", "franzosisch", "deutsch", "arabisch", "koptisch", "griechisch", "sprache",
  "anglais", "francais", "allemand", "arabe", "copte", "grec", "langue",
]);
const stripLanguagePrefixes = (token) =>
  token.replace(/^(بال|لل|ال)/u, "").replace(/^[بل]/u, "");
const isLanguageWord = (token) => LANGUAGE_WORDS.has(stripLanguagePrefixes(token));
const TRANSLATE_FILLER = new Set([
  "من", "الي", "الى", "في", "على", "علي", "او", "ايه", "ده", "دي", "دا",
  "جمله", "جمل", "كلمه", "كلام", "نص", "عباره", "عبارات", "فقره", "فقرات",
  // Latin filler (translate block only): articles, pronouns,
  // auxiliaries, politeness and the meta words for the thing translated.
  "the", "a", "an", "this", "that", "these", "those", "it", "its",
  "my", "me", "i", "you", "he", "she", "we", "they", "him", "her", "us", "them",
  "can", "could", "would", "should", "will", "shall", "do", "does", "did",
  "have", "has", "please", "just", "how", "in", "to", "from", "into", "for",
  "of", "and", "or",
  "sentence", "sentences", "text", "word", "words", "phrase", "phrases",
  "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einer", "einem",
  "dieser", "diese", "dieses", "diesen", "diesem",
  "ich", "du", "er", "sie", "es", "wir", "ihr", "mich", "dich", "mir", "dir",
  "mein", "meinen", "meine", "meiner",
  "bitte", "kann", "kannst", "konnen", "wie", "mal", "doch", "auch",
  "satz", "satze", "wort", "worter", "worte",
  "le", "la", "les", "de", "du", "des", "un", "une", "ce", "cet", "cette", "ces",
  "je", "tu", "il", "elle", "nous", "vous", "ils", "elles",
  "moi", "toi", "lui", "leur", "mon", "ma", "mes", "ton", "ta", "tes", "son", "sa", "ses",
  "peux", "pouvez", "pourriez", "comment", "en", "au", "aux", "a", "dans", "sur",
  "pour", "avec", "s", "te", "plait",
  "mot", "mots", "texte", "textes",
]);
// Filler words may carry an ال/بال/لل prefix («الجمله» is still «جمله»).
const isFillerWord = (token) =>
  TRANSLATE_FILLER.has(token) || TRANSLATE_FILLER.has(stripLanguagePrefixes(token));

// ---------------------------------------------------------------------------
// Meaning of a word: «معنى كلمة X» / «عايز اعرف معنى كلمة X» /
// «ما معنى X باللغة القبطية» / «عايز أعرف كلمة X ...» — extract X and
// dictionary-search it (same return-the-word pattern as translateOneWord).
// Fires only when the framing pattern is present — the tokens contain
// «معني», or they contain both «اعرف» and «كلمه» — and exactly one
// content word remains; 0 or 2+ content words → null (fall through,
// other intents unchanged). The «اعرف» + «كلمه» pair matters: «عايز
// اعرف الكود» (no «كلمه») must still reach the get-code intent.
// ---------------------------------------------------------------------------
const MEANING_FRAMING = new Set([
  "عايز", "عايزه", "عاوز", "عاوزه", "عايزين", "عاوزين",
  "اعرف",
  "ما",
  "معني",
  "يعني",
  "كلمه",
  "باللغه", "اللغه", "لغه", "القبطيه", "القبطي", "بالقبطي",
  "بالعربي", "بالعربيه", "عربي", "عربيه",
  "ايه",
]);
const extractMeaningWord = (tokens) => {
  const hasMeaning = tokens.includes("معني");
  const hasKnowWord = tokens.includes("اعرف") && tokens.includes("كلمه");
  // «يعني ايه كلمة نعمة» / «عايز اعرف نعمة يعني ايه»: «يعني» with
  // «كلمه» or «اعرف» is the same question («يعني ايه تعلم» alone has
  // neither, so it still falls through untouched).
  const hasYaniWord =
    tokens.includes("يعني") && (tokens.includes("كلمه") || tokens.includes("اعرف"));
  if (hasMeaning || hasKnowWord || hasYaniWord) {
    const content = tokens.filter((token) => !MEANING_FRAMING.has(token));
    if (content.length !== 1) return null;
    // Feature-word guard, scoped to the «ايه»-framed question forms
    // («ايه معنى X» / «يعني ايه [كلمة] X»): a meaning question about
    // a feature word is an intent ask, not a dictionary question, so
    // return null and let the intent phrases claim it («ايه معنى
    // الكود» → get-code). The guard uses hasWord, not a bare Set.has,
    // so the ال prefix is stripped («الكود» matches «كود»). A bare
    // «معني X» keeps the established behaviour — search X in the
    // dictionary even for a feature word (pinned in faq.test.js:
    // «معني درس/كيبورد/شهاده»); guarding it would turn a working
    // dictionary search into a failed raw-text search, because no
    // intent phrase claims «معني X».
    if (tokens.includes("ايه") && hasWord([content[0]], [...MEANING_FEATURE_WORDS])) return null;
    return content[0];
  }
  // «يعني ايه X» / «X يعني ايه» with no «كلمه»/«اعرف»: the same
  // question — extract X and search it, unless X is a feature word
  // (then the intent phrases below claim it) or there is no single
  // content word at all («يعني ايه» alone → null; «يعني ايه الكود
  // بتاعي غلط» has 3 content words → null, the code-error path
  // below is untouched).
  if (tokens.includes("يعني") && tokens.includes("ايه")) {
    const content = tokens.filter((token) => !MEANING_FRAMING.has(token));
    if (content.length !== 1) return null;
    if (hasWord([content[0]], [...MEANING_FEATURE_WORDS])) return null;
    return content[0];
  }
  // Latin: «what does X mean», «what is the meaning of X»,
  // «was bedeutet X», «was heißt X auf Koptisch», «que signifie X»,
  // «c'est quoi X», «que veut dire X» — extract X and search it.
  // A question about a FEATURE word is not a dictionary question:
  // «what does learn mean» stays null, exactly like Arabic
  // «يعني ايه تعلم» (the meaning markers below also block it from
  // hitting the learning intent).
  const hasLatinMeaning =
    hasWord(tokens, MEANING_MARKERS_LATIN) ||
    (hasWord(tokens, ["veut"]) && hasWord(tokens, ["dire"]));
  if (!hasLatinMeaning) return null;
  const content = tokens.filter((token) => !MEANING_FRAMING_LATIN.has(token));
  if (content.length !== 1) return null;
  if (MEANING_FEATURE_WORDS.has(content[0])) return null;
  return content[0];
};

// Latin meaning markers («what does X mean» / «was bedeutet X» /
// «que signifie X» / «c'est quoi X»).
const MEANING_MARKERS_LATIN = [
  "mean", "means", "meaning", "meant",
  "bedeutet", "bedeuten", "heisst", "heissen",
  "signifie", "signifier", "signification",
  "quoi",
];
const MEANING_FRAMING_LATIN = new Set([
  ...MEANING_MARKERS_LATIN,
  "what", "does", "do", "did", "is", "the", "of", "in", "a", "an", "it",
  "word", "please", "bitte",
  "was", "ist", "wie", "auf", "koptisch", "die", "der", "das", "den", "dem", "von",
  "bedeutung", "wort",
  "que", "qu", "c", "est", "ce", "veut", "dire", "le", "la", "les",
  "de", "du", "des", "en", "copte", "mot",
  // Language words are framing too («what does X mean in Coptic» →
  // X, not «X coptic»).
  "english", "french", "german", "arabic", "coptic", "greek", "language",
  "englisch", "franzosisch", "deutsch", "arabisch", "griechisch", "sprache",
  "anglais", "francais", "allemand", "arabe", "grec", "langue",
]);
// Feature words: a meaning question about one of these is not a
// dictionary question in any language.
const MEANING_FEATURE_WORDS = new Set([
  "learn", "learning", "lernen", "apprendre", "lesson", "lessons",
  "lektion", "lektionen", "lecon", "lecons", "code", "codes",
  "certificate", "certificates", "zertifikat", "zertifikate",
  "certificat", "certificats", "keyboard", "keyboards", "tastatur",
  "tastaturen", "clavier", "claviers", "bot", "bots", "robot", "robots",
  "app", "apps", "application", "applications", "name", "names", "namen",
  "nom", "noms", "download", "downloads", "herunterladen", "telecharger",
  "telechargement", "coptic", "koptisch", "copte", "language", "languages",
  "sprache", "langue", "exam", "exams", "examen", "examens", "prufung",
  "prufungen", "level", "levels", "niveau", "niveaux", "stufe", "stufen",
  "translate", "translation", "ubersetzen", "ubersetzung", "traduire",
  "traduction", "word", "words", "wort", "worter", "mot", "mots",
  "sentence", "sentences", "satz", "phrase", "phrases",
  "تعلم", "اتعلم", "تعليم", "درس", "دروس", "كود", "كودي", "شهاده",
  "كيبورد", "بوت", "تطبيق", "برنامج", "اسم", "اسمي", "نطق", "مستوي",
  "مستويات", "امتحان", "ترجمه", "ترجم",
]);

// ---------------------------------------------------------------------------
// Intent triggers (all words/phrases in normalized form).
// ---------------------------------------------------------------------------
const GETCODE_PHRASES = [
  "رقم كودي", "get code", "الكود الخاص", "رقمي الكودي",
  // Meaning questions about the code are code asks, not dictionary
  // questions («يعني ايه الكود» / «ايه معنى الكود» → get-code).
  "يعني ايه الكود", "ايه معني الكود",
  // English
  "how do i get the code", "how to get the code", "how can i get the code",
  "where is my code", "where is the code", "where s my code",
  "i forgot my code", "forgot my code", "i forgot the code", "forgot the code",
  "i lost my code", "lost my code", "i lost the code",
  "my code is wrong", "the code is wrong", "code is wrong",
  "my code doesn t work", "the code doesn t work", "code doesn t work",
  "code is not working", "my code is not working",
  "i need my code", "i want my code", "i need the code", "i want the code",
  "get my code", "get the code", "i can t remember my code",
  "my code doesn t", "code not working", "i didn t get my code",
  "i didn t receive my code",
  // German
  "wie bekomme ich den code", "wie erhalte ich den code",
  "wo ist mein code", "wo ist der code",
  "ich habe meinen code vergessen", "ich habe den code vergessen",
  "mein code funktioniert nicht", "der code funktioniert nicht",
  "code funktioniert nicht", "ich habe meinen code verloren",
  "mein code ist falsch", "der code ist falsch",
  "ich brauche meinen code", "ich brauche den code",
  "ich mochte meinen code", "ich will meinen code",
  // French
  "comment obtenir le code", "comment avoir le code",
  "comment recuperer le code", "comment recuperer mon code",
  "ou est mon code", "ou est le code",
  "j ai oublie mon code", "j ai perdu mon code",
  "le code ne fonctionne pas", "mon code ne fonctionne pas",
  "mon code ne marche pas", "le code ne marche pas",
  "mon code est faux", "le code est faux",
  "je veux mon code", "j ai besoin de mon code",
];
const GETCODE_WORDS = ["كود", "كودي", "getcode", "code"];
const GETCODE_CONTEXT = [
  ...WANT, ...HOW, "احصل", "ينفع", "غلط", "اجيب", "اطلع", "استلم", "اخد",
  "ضاع", "نسيت", "مش", "شغال", "اعمل", "افتح",
  "ناسي", "عارف", "راح", "اتمسح", "واصل", "واصلني", "موصلش", "ماوصلش", "وصل", "بيتبعت",
  // «code» in its own context: «الكود code» / «my code» / «the code»
  // is a code ask (a bare «code» alone is still stopped by the
  // single-word guardrail, and «what does the code mean» by the
  // meaning-question block).
  "code", "my",
  "get", "got", "forgot", "forgotten", "forget", "remember", "lost", "lose",
  "wrong", "work", "works", "working", "doesn", "not", "find", "receive",
  "received", "give", "gimme", "send", "sent", "please", "didn", "t", "can",
  "cant", "cannot", "isn",
  "mein", "meinen", "den", "der", "ich", "mir", "bekomme", "funktioniert",
  "falsch", "vergessen", "verloren",
  "mon", "oublie", "perdu", "fonctionne", "marche", "faux", "recuperer",
  "ai", "plus", "retrouve",
];

const LEARNING_PHRASES = [
  "قواعد نطق", "نطق حرف", "نطق الحروف", "نطق الحرف",
  // Meaning question about learning is a learning ask («يعني ايه تعلم»).
  "يعني ايه تعلم",
  "تعليم القراءه", "تعلم القراءه", "اتعلم القراءه",
  "تعلم اللغه", "اتعلم اللغه", "تعليم اللغه",
  "اتعلم قبطي", "تعلم قبطي", "تعليم قبطي",
  "دروس المستوي", "المستوي الاول", "المستوي الثاني", "المستوي التاني",
  // Other dialects: «بدي أتعلم»، «كيف أتعلم»، «شلون أتعلم»، «كيفاش نتعلم».
  "من وين ابدا", "كيف ابدا", "شلون ابدا", "كيفاش نتعلم", "بدي اتعلم",
  "بدي اتعلم قبطي", "اريد ان اتعلم", "بغيت نتعلم", "ابغى اتعلم",
  "كيف اتعلم", "شلون اتعلم", "وين الدروس",
  // Statements phrased as facts: «مش لاقي الدروس».
  "مش لاقي الدروس", "مش لاقي الدرس", "مش لاقي دروس", "مش عارف ابدا منين",
  // English
  "i want to learn coptic", "want to learn coptic", "learn coptic",
  "learn the coptic language", "how do i start", "how to start",
  "how do i learn", "how to learn", "how can i learn coptic",
  "how to learn coptic", "teach me coptic", "i want to learn",
  "start learning", "coptic lessons", "learn coptic language",
  "i want to study coptic", "coptic language lessons",
  "how do i start learning", "i want to learn level one",
  "i want to learn level two", "lessons for level one",
  "lessons for level two", "where are the lessons",
  "can t find the lessons", "cant find the lessons",
  "i can t find the lessons", "i don t know where to start",
  "i don t know how to start", "where do i start",
  "how do i learn coptic", "i want the lessons",
  // German
  "ich mochte koptisch lernen", "koptisch lernen",
  "wie fange ich an", "wie kann ich koptisch lernen",
  "ich will koptisch lernen", "lehre mich koptisch",
  "bring mir koptisch bei",
  "ich weiss nicht wo ich anfangen soll", "wo sind die lektionen",
  "ich finde die lektionen nicht",
  // French
  "je veux apprendre le copte", "apprendre le copte",
  "comment commencer", "comment apprendre le copte",
  "je veux apprendre", "apprends moi le copte",
  "apprenez moi le copte", "je voudrais apprendre le copte",
  "cours de copte", "lecons de copte",
  "je ne sais pas par ou commencer", "ou sont les lecons",
  "je ne trouve pas les lecons",
];
const LEARNING_WORDS = [
  "اتعلم", "تعلم", "تعليم", "دروس", "مستويات", "مستوي", "درس", "نطق",
  "انطق", "قراءه",
  // «ازاي ابدأ» / «منين ابدأ» / «علمني قبطي»: the starting words and the
  // teach-stem (also the bare «علم») are learning words.
  "ابدا", "ابتدي", "علم", "علمني", "علموني", "علمنا",
  // Maghrebi «نتعلم».
  "نتعلم",
  // English/German/French conjugations included: «i learn»,
  // «ich lerne», «j'apprends».
  "learn", "learns", "learning", "learned",
  "lerne", "lernst", "lernt", "lernen",
  "apprends", "apprenez", "apprenons", "apprennent", "apprendre",
  "lessons", "lesson", "lektion", "lektionen", "lecon", "lecons",
  "unterricht", "kurs", "cours",
  "start", "begin", "beginnen", "anfangen", "commencer",
  "teach", "teaches", "teaching", "study", "studying",
  "pronounce", "pronunciation", "aussprache", "prononciation", "prononcer",
];
const LEARNING_CONTEXT = [
  ...WANT, ...HOW, "ازاي", "ابدا", "ادخل", "افتح", "نفسي", "ابتدي",
  "قبطي", "اللغه", "لغه", "انا", "اول", "الاول", "التاني", "الثاني",
  "حرف", "الحروف", "قواعد", "منين",
  // «the lesson» is deliberately NOT covered by a bare word+context
  // hit: «lesson»/«level»/«lektion» are trigger words, not context, so
  // «the name of the lesson» stays out of learning (like Arabic
  // «اسم الدرس»); «lesson 1» / «the first lesson» still hit via «1»/«first».
  "one", "two", "1", "2",
  "first", "second", "beginner", "show", "open", "me", "please",
  "find", "finde", "trouve",
  "coptic", "koptisch", "copte", "sprache", "langue",
  "debuter", "anfangen", "commencer", "niveau", "stufe",
];

// ---------------------------------------------------------------------------
// Code error in the exam (user 4 Dec ~07:09): an error word + a code
// word. Checked BEFORE get-code — «الكود غلط» is an error report, not
// a code ask. «مش شغال» is deliberately NOT an error word here:
// «الكود مش شغال» stays get-code (existing behavior); only the
// «مش شغال في الامتحان» phrase (with the exam word) is an error.
// «faux» is likewise NOT an error word: «mon code est faux» stays
// get-code, exactly like the French get-code test.
// ---------------------------------------------------------------------------
const CODE_ERROR_PHRASES = [
  "مش شغال في الامتحان",
  "الامتحان مش قابل الكود", "مش قابل الكود", "الكود مش قابل",
  "الكود غلط في الامتحان", "بيقولي الكود غلط",
  "code doesn t work in the exam", "code doesn t work in exam",
  "my code doesn t work in the exam",
  "der code funktioniert nicht in der prufung",
  "code funktioniert nicht in der prufung",
  "le code ne fonctionne pas dans l examen",
  "code ne fonctionne pas dans l examen",
];
const CODE_ERROR_WORDS = ["كود", "كودي", "code"];
const CODE_ERROR_ERROR_WORDS = [
  "خطا", "غلط", "مرفوض", "مرفوضه",
  "wrong", "invalid", "error", "errors",
  "falsch", "fehler", "incorrect", "erreur",
];

// ---------------------------------------------------------------------------
// Oral quiz + electronic exam (user 4 Dec ~07:09): both reuse the
// LEARNING entry exactly — same level-choice message, same faqLearnLevel
// state, same openReplyMenu. A want/verb word + the oral/exam word is
// required; a bare «امتحان» / «الشفوي» / «exam» / «oral» alone stays a
// dictionary search (the single-word guardrail + no context word).
// Oral is checked before electronic: «عايز أمتحن شفوي» is the oral
// quiz, not the electronic exam. The FINAL exam («النهائي»/«final» +
// an exam word) matches NEITHER — it has its own flow, not the
// learning entry.
// «ادخل» / «اول» / «الثاني» are deliberately NOT exam-context words:
// the old exam-gating question («انا دخلت اول امتحان مش راضي ادخل
// الامتحان الثاني») has no want/verb word and must keep falling
// through to the dictionary search untouched.
// ---------------------------------------------------------------------------
const ORAL_PHRASES = [
  "اختبار الشفوي", "الامتحان الشفوي", "امتحان الشفوي",
  "oral quiz", "oral exam", "the oral quiz", "the oral exam",
  "mundliche prufung", "die mundliche prufung",
  "examen oral", "l examen oral",
  "i want to take the oral quiz", "i want the oral exam",
];
const ORAL_WORDS = ["شفوي", "شفهي", "oral", "oraux", "mundlich", "mundliche"];
const ORAL_CONTEXT = [
  ...WANT, ...HOW, "احل", "حل", "امتحن", "اختبار", "اختبارات",
  "امتحان", "امتحانات",
  "quiz", "quizzes", "exam", "exams", "examen", "examens",
  "prufung", "prufungen", "take", "passer", "machen", "pass", "passe",
  "محتاج", "محتاجه", "محتاجين", "نفسي", "ادخل", "افتح", "اعمل",
];

const EXAM_PHRASES = [
  "الامتحان الالكتروني", "امتحان الكتروني",
  "electronic exam", "the electronic exam",
  "online exam", "the online exam",
  "elektronische prufung", "die elektronische prufung",
  "examen electronique", "l examen electronique",
  "i want to take the exam", "i want the online exam",
];
const EXAM_WORDS = [
  "امتحان", "امتحانات", "اختبار", "اختبارات", "امتحن", "همتحن",
  "exam", "exams", "examen", "examens", "prufung", "prufungen",
  "الكتروني", "الكترونيه", "electronic", "electronique",
  "elektronische", "elektronischen", "online",
];
const EXAM_CONTEXT = [
  ...WANT, ...HOW, "امتحن", "احل", "حل", "اختبار", "افتح", "اعمل",
  "take", "passer", "machen", "pass", "do",
  "online", "الكتروني", "electronic", "electronique", "elektronische",
  "محتاج", "محتاجه", "محتاجين", "نفسي",
];
// «النهائي»/«final» + an exam word = the FINAL exam, never the
// learning entry (see the electronic-exam check below).
const isFinalExam = (tokens) =>
  hasWord(tokens, ["نهايي", "final"]) &&
  hasWord(tokens, ["امتحان", "امتحانات", "اختبار", "اختبارات", "امتحن", "exam", "exams", "examen", "examens", "prufung", "prufungen"]);

const BOTINFO_PHRASES = [
  "بوت ولا شخص", "بوت ولا انسان", "تساعدني في ايه", "تقدر تساعدني",
  // «اشرح البوت» asks (9 Dec 2026): «اشرح البوت دا/ده»، «اشرحلي
  // البوت»، «شرح البوت»، «عايز شرح [لل]بوت»، «explain this/the bot»,
  // «what is this bot», «يعني ايه البوت» → the main menu.
  "اشرح البوت", "اشرح البوت دا", "اشرح البوت ده", "اشرحلي البوت",
  "اشرح لي البوت", "شرح البوت", "عايز شرح البوت", "اشرحلي البوت ده",
  "البوت ده ايه", "ايه البوت ده", "عايز شرح للبوت",
  "explain this bot", "explain the bot", "what is this bot",
  "يعني ايه البوت",
  "تساعدني بايه", "وظائف البوت", "وظايف البوت", "مهام البوت",
  "البوت بيعمل ايه", "انت بتعمل ايه", "بتعمل ايه", "تعمل ايه", "وظيفتك ايه", "اسمك ايه",
  "ايه اسمك", "انت اسمك ايه", "انت مين", "مين انت", "تعرف تعمل ايه",
  "امكانيات البوت", "مميزات البوت", "ايه اللي تقدر تعمله", "انت بوت",
  // Vague / lost: genuinely ambiguous → bot-info is the safe pointer.
  "ممكن تساعدني", "ساعدني", "محتاج مساعده", "محتاج مساعدة",
  "انا تايه", "مش فاهم حاجه", "مش فاهم حاجة", "انا جديد",
  "مش عارف اعمل ايه", "انا جديد ومش عارف اعمل ايه",
  "ازاي استخدم البوت", "ازاي استعمل البوت", "البوت ده بيعمل ايه بالظبط",
  "انت بتعمل ايه بالظبط",
  // English
  "what can you do", "what can you do for me", "what do you do",
  "are you a bot or a person", "are you a bot", "are you human",
  "are you a robot", "what are you", "who are you",
  "what is your name", "what s your name", "how can you help me",
  "what can i do with you", "can you help me", "help me",
  "how do i use the bot", "how to use the bot", "how do i use this bot",
  "how does this bot work", "how does the bot work",
  "i m lost", "i am lost", "i don t understand", "i m new here",
  "i don t know what to do", "what can the bot do",
  "can the bot help me",
  // German
  "was kannst du", "was kannst du tun", "was machst du",
  "bist du ein bot oder ein mensch", "bist du ein bot",
  "bist du ein mensch", "wer bist du", "wie heisst du",
  "was ist dein name", "kannst du mir helfen",
  "wie kannst du mir helfen", "wie benutzt man den bot",
  "wie funktioniert der bot", "ich bin verloren",
  "ich verstehe nicht", "ich bin neu hier",
  "ich weiss nicht was ich tun soll",
  // French
  "que peux tu faire", "es tu un robot ou une personne",
  "es tu un robot", "es tu humain", "qui es tu",
  "comment t appelles tu", "quel est ton nom", "tu peux m aider",
  "que fais tu", "qu est ce que tu fais",
  "qu est ce que tu peux faire", "comment utiliser ce bot",
  "comment utiliser le bot", "comment ca marche",
  "comment fonctionne ce bot", "je suis perdu",
  "je ne comprends pas", "je suis nouveau ici",
  "je ne sais pas quoi faire",
];
const BOTINFO_WORDS = ["بوت", "bot", "robot"];
const BOTINFO_CONTEXT = [
  ...WANT,
  "ولا", "شخص", "انسان", "ايه", "اسمك", "مين", "بتعمل", "تعمل",
  "وظائف", "وظايف", "تقدر", "تساعد", "ساعد", "ممكن", "انت",
  "امكانيات", "مميزات", "خدمات", "بيعمل",
  "استخدم", "استخدام", "استعمل",
  // Explain words, so word-order variants («اشرحلي البوت بالتفصيل»)
  // reach bot-info through word+context too. «اشرحلي كلمة سلام» has
  // no بوت/bot token, so it still must not match bot-info.
  "اشرح", "اشرحلي", "شرح", "explain",
  "you", "your", "are", "what", "who", "name", "do", "does", "help",
  "can", "could", "human", "person", "people",
  "mensch", "bist", "du", "heisst", "heissen", "namen",
  "humain", "humaine", "personne", "peux", "fais", "tu", "es", "vous",
  "aider", "aide", "machen", "machst", "tun", "tust", "kannst", "kann",
  "use", "using", "utiliser", "benutzen", "verwenden",
  "fonctionne", "marche",
];

const DOWNLOAD_PHRASES = [
  "احمل البرنامج", "احمل التطبيق", "انزل التطبيق", "انزل البرنامج",
  "تحميل التطبيق", "تحميل البرنامج", "حمل التطبيق",
  "تثبيت التطبيق", "تثبيت البرنامج", "انزل الابلكيشن",
  "تحميل الابلكيشن", "تحميل الابليكيشن", "انزل الابليكيشن",
  "لينك التحميل", "رابط التحميل", "رابط التطبيق", "لينك التطبيق",
  "حملت التطبيق", "نزلت التطبيق", "حملت البرنامج", "نزلت البرنامج",
  "التطبيق مش بينزل", "البرنامج مش راضي ينزل", "البرنامج مش راضي يتثبت",
  // English
  "how do i download the app", "how to download the app",
  "download the app", "download link", "app download link",
  "i can t download the app", "can t download the app",
  "i cannot download the app", "where is the download link",
  "how do i install the app", "where can i download the app",
  "the app won t download", "i can t download",
  "send me the links", "send me the link", "give me the link",
  "where are the links", "i need the link",
  // German
  "wie lade ich die app herunter", "wie kann ich die app herunterladen",
  "ich kann die app nicht herunterladen", "app herunterladen",
  "download link", "wo ist der download link",
  "wo kann ich die app herunterladen",
  // French
  "comment telecharger l application", "comment telecharger l app",
  "je n arrive pas a telecharger l application",
  "lien de telechargement", "telecharger l application",
  "je n arrive pas a telecharger", "ou est le lien de telechargement",
];
const DOWNLOAD_VERBS = ["تحميل", "احمل", "انزل", "حمل", "نزل", "تثبيت", "تنزيل", "اثبت", "ثبت", "download", "ينزل", "بينزل", "افتح", "بيفتح", "يفتح", "حملت", "نزلت", "حملته", "نزلته", "يتثبت", "herunterladen", "herunter", "laden", "lade", "telecharger", "telecharge", "install", "installer", "downloaden", "open", "offnen", "ouvrir", "send", "give"];
const DOWNLOAD_NOUNS = ["تطبيق", "برنامج", "ابلكيشن", "ابليكيشن", "app", "application", "apk", "appli", "links"];
const DOWNLOAD_CONTEXT = ["منين", "فين", "ازاي", "لينك", "رابط", "عايز", "اعمل", "link", "lien", "where", "how", "can", "t", "not", "cant", "cannot", "won", "doesn", "please", "ou", "comment", "ich", "je", "mochte", "veux", "arrive", "send", "give", "me"];

// ---------------------------------------------------------------------------
// Donate (10 Dec 2026): the FAQ intent + the /donate command share
// DONATE_TEXT above. Phrases are the task list verbatim (normalized:
// ة→ه, ى→ي, alef folding) plus the same ask in the other Egyptian
// verb forms (عاوز/عايزه) — «تبرع» / «التبرع» / «donate» also trigger
// BARE (exact whole-token check in matchFaqInner, before the
// single-word guardrail). «support» is deliberately NOT a trigger
// word: «i need support» is a help ask, not a donation — «support
// the dictionary» only matches as a phrase. A dictionary question
// about donating («معني تبرع») never reaches here: the meaning
// extraction above returns meaningWord first.
// ---------------------------------------------------------------------------
const DONATE_PHRASES = [
  "تبرع", "التبرع", "تبرع للقاموس", "التبرع للقاموس",
  "عايز اتبرع", "عايزه اتبرع", "عاوز اتبرع", "عاوزه اتبرع",
  "عايز اتبرع للقاموس", "عايزه اتبرع للقاموس",
  "ازاي اتبرع", "كيف اتبرع", "ازاي اتبرع للقاموس", "كيف اتبرع للقاموس",
  "ادعم القاموس", "عايز ادعم القاموس", "عايزه ادعم القاموس",
  "عاوز ادعم القاموس", "عاوزه ادعم القاموس", "دعم القاموس",
  "عايز ادعم", "عايز ادعمكم",
  "ساهم في القاموس", "عايز اساهم في القاموس", "المساهمه في القاموس",
  "تبرعات", "التبرعات",
  // English
  "donate", "i want to donate", "i would like to donate",
  "how can i donate", "how do i donate", "how to donate",
  "donate to the dictionary",
  "support the dictionary", "i want to support the dictionary",
  "i would like to support the dictionary",
  "how can i support the dictionary", "how do i support the dictionary",
  "support the coptic dictionary",
  "i want to support the coptic dictionary",
];
const DONATE_WORDS = [
  "تبرع", "تبرعات", "اتبرع", "اتبرعوا", "تبرعوا", "ادعم", "ادعمي",
  "ادعموا", "ساهم", "ساهمي", "ساهموا", "دعم",
  "donate", "donates", "donated", "donating", "donation", "donations",
];
// Bare single-word donate triggers (exact whole token, ال prefix
// allowed: «التبرع» matches «تبرع»). «متبرع» does NOT match — it is
// a different word and stays a dictionary search.
const DONATE_SINGLE_WORDS = ["تبرع", "donate"];
const DONATE_CONTEXT = [
  ...WANT, ...HOW,
  "قاموس", "القاموس", "للقاموس", "قبطي", "coptic", "dictionary",
];

const CERTIFICATE_PHRASES = [
  "اخد الشهاده", "اخذ الشهاده", "اطلع الشهاده", "ازاي اخد الشهاده",
  // Meaning question about the certificate is a certificate ask.
  "يعني ايه الشهاده",
  "عايز الشهاده", "استلم الشهاده", "الشهاده بتطلع", "اطلع شهاده", "اخد شهاده",
  "الشهاده لسه مطلعتش",
  // English
  "how do i get the certificate", "how to get the certificate",
  "how can i get the certificate", "i want the certificate",
  "i want my certificate", "when do i get the certificate",
  "when will i get the certificate", "where is my certificate",
  "where is the certificate", "i finished and want the certificate",
  "i have finished and want the certificate",
  // German
  "wie bekomme ich das zertifikat", "ich mochte das zertifikat",
  "ich will das zertifikat", "wann bekomme ich das zertifikat",
  "wo ist mein zertifikat", "ich habe das zertifikat nicht erhalten",
  // French
  "comment obtenir le certificat", "je veux le certificat",
  "je veux mon certificat", "ou est mon certificat",
  "quand est ce que je recois le certificat",
];
const CERTIFICATE_WORDS = ["شهاده", "certificate", "zertifikat", "certificat"];
const CERTIFICATE_CONTEXT = [
  ...WANT, ...HOW, "اخد", "اخذ", "ازاي", "كورس", "اطلع",
  "اجيب", "فين", "امتي", "امتى", "استلم", "احصل", "ممكن", "ايه",
  "بتطلع", "بتتاخد", "اخدها", "اطلعها", "بتاعتي", "بتاعي", "المستوي", "مستوي",
  "لسه", "لسا", "مطلعتش", "موصلتش", "جايه", "جاي", "وصلت", "خلصت", "خلص",
  // «certificate» in its own context: «the certificate» / «my
  // certificate» is a certificate ask (same pattern as get-code).
  "certificate",
  "get", "when", "where", "how", "receive", "received", "recevoir",
  "recuperer", "obtenir", "finished", "finish", "done", "my", "first",
  "level", "wann", "bekomme", "erhalten", "quand", "recois", "please",
];

const KEYBOARD_PHRASES = [
  "لوحه المفاتيح", "مسطره المسافات", "كيبورد قبطي",
  "الكيبورد مش ظاهر", "الكيبورد مش موجود",
  // English
  "coptic keyboard", "the coptic keyboard", "how do i type in coptic",
  "how to type in coptic", "i want the coptic keyboard",
  "where is the coptic keyboard", "how can i write in coptic",
  "coptic typing", "how do i type coptic",
  // German
  "koptische tastatur", "die koptische tastatur",
  "wie schreibe ich auf koptisch", "wie kann ich auf koptisch schreiben",
  "koptisch schreiben",
  // French
  "clavier copte", "le clavier copte", "comment ecrire en copte",
  "je veux le clavier copte", "ou est le clavier copte",
];
const KEYBOARD_WORDS = ["كيبورد", "مفاتيح", "keyboard", "tastatur", "clavier"];
const KEYBOARD_CONTEXT = [
  ...WANT, ...HOW, "افتح", "اظهر", "اضغط", "زر", "زرار", "القبطي",
  "قبطي", "اكتب", "الكتابه", "كتابه", "لوحه", "مفاتيح", "مسطره", "مسافات",
  "ظاهر", "مختفي",
  // «keyboard» in its own context: «the keyboard» is a keyboard ask.
  "keyboard", "tastatur", "clavier",
  "coptic", "koptisch", "copte", "type", "typing", "write", "writing",
  "open", "show", "schreiben", "schreib", "ecrire", "ecris", "please",
];

const NAME_VERBS = ["اكتب", "اكتبلي", "اكتبي", "كتابه", "write", "writes", "writing", "schreib", "schreiben", "schreibe", "schreibt", "ecris", "ecrire", "ecrivez"];
const NAME_WORDS = [
  "اسم", "اسمي", "اسماء", "امي", "ابي", "ابويا", "اخويا", "اختي",
  "اسمه", "اسمها", "اسمك",
  "name", "namen", "nom",
];
// Possessive name words: «اسمي»/«اسمك»/… name a person, so «ترجم اسمي»
// and «عايز اسمي بالقبطي» are name asks with no verb needed.
const NAME_POSSESSIVE = [
  "اسمي", "اسمه", "اسمها", "اسمك", "امي", "ابي", "ابويا", "اخويا", "اختي",
];
// Latin possessive name phrases («my name», «meinen Namen», «mon nom»).
const NAME_POSSESSIVE_PHRASES = ["my name", "mein name", "meinen namen", "mon nom"];
const NAME_COPTIC_WORDS = ["قبطي", "قبطيه", "حروف", "coptic", "koptisch", "koptischen", "koptischer", "copte"];
// Want/need verbs for the name-need clause: «محتاج اسم مينا»,
// «I need the name Mina», «ich brauche den Namen Mina»,
// «je veux mon nom». «like» is deliberately NOT here: «I like my
// name» is a statement, not a request («would» covers «would like»).
const NAME_NEED_VERBS = [
  "عايز", "عايزه", "عاوز", "عاوزه", "عايزين", "عاوزين",
  "بدي", "اريد", "ابغى", "ابغي", "بغيت", "نبغي", "ابي", "احتاج", "اود",
  "محتاج", "محتاجه", "محتاجين",
  "ابعتلي", "ابعت", "ابعتي", "ابعتولي", "ارسل", "ارسللي",
  // Write verbs: «اكتبلي اسم مينا» / «اكتب اسم روماني صفوت» is a name
  // ask too (user 8 Dec 2026: the bot wrote only the first name). The
  // keyboard intent is unaffected: it needs a Coptic word AND no name
  // word, and «اكتب اسم الدرس» is still blocked by THING_NOUNS below.
  "اكتب", "اكتبلي", "اكتبي",
  "want", "wants", "need", "needs", "would",
  "mochte", "will", "brauche", "brauchst", "brauchen",
  "veux", "veut", "voudrais", "besoin",
  "send", "give", "gib",
];
// Non-person nouns: «اسم» + one of these names a THING, not a person —
// «عايز اسم الدرس», «the name of the lesson», «der Name der Lektion»,
// «le nom de la leçon» must NOT hit the name intent.
const THING_NOUNS = [
  "درس", "دروس", "كتاب", "كتب", "مستوي", "مستويات", "تطبيق", "تطبيقات",
  "برنامج", "برامج", "بوت", "امتحان", "امتحانات", "شهاده", "شهادات",
  "فيديو", "فيديوهات", "صوره", "صور", "قناه", "قنوات", "صفحه", "صفحات",
  "لينك", "رابط", "روابط", "موقع", "اغنيه", "اغاني", "كورس", "كورسات",
  "محاضره", "محاضرات", "حلقه", "حلقات",
  "كود", "كودي", "كيبورد", "مفاتيح", "لغه",
  "lesson", "lessons", "book", "books", "level", "levels", "app", "apps",
  "bot", "bots", "exam", "exams", "certificate", "certificates",
  "video", "videos", "picture", "pictures", "channel", "channels",
  "page", "pages", "link", "links", "website", "song", "songs",
  "course", "courses", "code", "getcode", "keyboard", "tastatur",
  "clavier", "language", "sprache", "langue",
  "lektion", "lektionen", "buch", "bucher", "stufe", "stufen",
  "prufung", "prufungen", "zertifikat", "zertifikate", "seite", "seiten",
  "kanal", "kanale",
  "lecon", "lecons", "livre", "livres", "niveau", "niveaux",
  "examen", "examens", "certificat", "certificats", "chaine", "chaines",
  "lien", "liens", "cours", "site", "chanson", "chansons",
];

// A word+context match: the trigger word plus an intent context word.
// «معني»/«يعني» block it (dictionary question about that word).
const wordContextMatch = (tokens, words, context) =>
  hasWord(tokens, words) && hasWord(tokens, context) && !isDictionaryQuestion(tokens);

// A bare intent word + «؟»/«?» is a QUESTION about that thing, not a
// dictionary lookup («الكود؟» → get-code; «سلام؟» stays a lookup).
// Conservative: only the clear intent words below.
const QUESTION_WORDS = {
  "الكود": "getcode", "code": "getcode",
  "الشهاده": "certificate", "certificate": "certificate",
  "zertifikat": "certificate", "certificat": "certificate",
  "الدروس": "learning", "الدرس": "learning",
  "lessons": "learning", "lesson": "learning",
  "lektion": "learning", "lecon": "learning",
  "الكيبورد": "keyboard", "keyboard": "keyboard",
  "tastatur": "keyboard", "clavier": "keyboard",
  "التطبيق": "download", "البرنامج": "download",
  "app": "download", "اللينك": "download", "لينك": "download",
  "link": "download", "الرابط": "download", "رابط": "download",
  "التبرع": "donate", "تبرع": "donate", "donate": "donate",
};

// The slash rule (user 4 Dec ~06:30): a command only counts WITH its
// leading «/». A bare command name typed without the slash («start»,
// «links», «getcode» …) is a dictionary word and must fall through to
// the dictionary search — «start» is IN the dictionary, so it has to
// search. Natural-language questions («عايز الكود») never needed a
// slash and are unaffected.
const BARE_COMMAND_NAMES = new Set([
  "getcode", "learnhere", "menu", "copticname", "links", "start", "keyboard",
]);

// ---------------------------------------------------------------------------
// Pronounce ANY word (10 Dec 2026, user order): a request to pronounce
// any word, with NO specific word named («انطقلي اي كلمه»,
// «pronounce any word») — the bot replies «نعم، قم بكتابة أي كلمة
// للبحث». Checked BEFORE learning: the pronunciation-rules lesson is
// a different ask («ازاي انطق حرف الالف» stays learning).
// Trigger: a pronounce verb + an "any" marker + the word "word", and
// NOTHING else except allowed framing words. Any extra content word
// blocks the match — «انطقلي اي كلمه سلام» names سلام, so it stays a
// dictionary search, and «ايه نطق كلمه سلام» has no «اي» marker at
// all («ايه» is not «اي»).
// ---------------------------------------------------------------------------
// Pronounce verbs. Arabic: the نطق family — strip a leading «ال»
// (also «بال»/«لل») and an optional «ت/ي/ه» prefix, then test
// startsWith("نطق") || startsWith("انطق"): «انطق», «انطقلي»,
// «تنطقلي», «نطق», «ينطق». matchesWord("انطقلي", "انطق") does NOT
// match, so this helper exists. Latin: pronounce/say (EN), sprich/
// sag (DE), prononcer/dire (FR).
const isPronounceVerbToken = (token) => {
  const t = squeeze(token);
  const ar = t.replace(/^و/u, "").replace(/^(بال|لل|ال)/u, "").replace(/^[تيه]/u, "");
  if (ar.startsWith("نطق") || ar.startsWith("انطق")) return true;
  return (
    t.startsWith("pronounc") || t === "say" || t === "says" ||
    t.startsWith("sprich") || t === "sag" || t === "sagst" || t === "sagt" ||
    t.startsWith("sagen") || t.startsWith("aussprech") ||
    t.startsWith("prononc") || t === "dis" || t === "dire" || t === "dites"
  );
};
// "Any" markers: «اي» (AR), «any» (EN), «irgendein…» (DE), «importe»
// (FR, from «n'importe»). The word "word": «كلمه» / «word» / «wort» /
// «mot». German «irgendein Wort» and French «n'importe quel mot»
// name no verb — the any+word pair alone is the ask.
const isPronounceAnyToken = (token) =>
  token === "اي" || token === "any" || token.startsWith("irgendein") || token === "importe";
const PRONOUNCE_WORD_TOKENS = new Set(["كلمه", "word", "wort", "mot"]);
// Framing words allowed around a pronounceAny ask (task list, 10 Dec
// 2026): قبطي، بالعربي، ممكن، من فضلك، لو سمحت، please, bitte، «لي»،
// يا، بوت، عايز، ازاي، اي، ايه، coptic, any, a — plus the bare/prefixed
// twins (عربي/بالقبطي) and the function words a German/French ask
// needs (quel, aus, n). Anything else is a content word and blocks.
const PRONOUNCE_ANY_FRAMING = new Set([
  "قبطي", "بالقبطي", "عربي", "بالعربي", "ممكن", "من", "فضلك", "لو", "سمحت",
  "please", "bitte", "لي", "يا", "بوت", "عايز", "عاوز", "ازاي", "اي", "ايه",
  "coptic", "any", "a",
  "quel", "quelle", "n", "aus", "einen", "einem", "einer", "eines", "eine",
]);
function matchPronounceAnyTokens(tokens) {
  // A token counts if it matches raw OR squeezed («كلممه» → «كلمه»).
  // The raw form is checked first: squeezing corrupts words with a
  // legitimate doubled letter («ممكن» → «مكن»).
  const isAny = (token) => isPronounceAnyToken(token) || isPronounceAnyToken(squeeze(token));
  const isWord = (token) =>
    PRONOUNCE_WORD_TOKENS.has(token) || PRONOUNCE_WORD_TOKENS.has(squeeze(token));
  const isFraming = (token) =>
    PRONOUNCE_ANY_FRAMING.has(token) || PRONOUNCE_ANY_FRAMING.has(squeeze(token));
  const isDeAny = (token) => token.startsWith("irgendein") || squeeze(token).startsWith("irgendein");
  const isDeWord = (token) => token === "wort" || squeeze(token) === "wort";
  const isFrAny = (token) => token === "importe" || squeeze(token) === "importe";
  const isFrWord = (token) => token === "mot" || squeeze(token) === "mot";
  const hasVerb = tokens.some(isPronounceVerbToken);
  const hasAny = tokens.some(isAny);
  const hasWord = tokens.some(isWord);
  // German «irgendein Wort» and French «n'importe quel mot» name no
  // verb — the any+word pair alone is the ask.
  const hasDePair = tokens.some(isDeAny) && tokens.some(isDeWord);
  const hasFrPair = tokens.some(isFrAny) && tokens.some(isFrWord);
  if (!(hasVerb && hasAny && hasWord) && !hasDePair && !hasFrPair) return false;
  return tokens.every(
    (token) =>
      isPronounceVerbToken(token) || isAny(token) || isWord(token) || isFraming(token),
  );
}
// Spaceless any-word markers («اي» + «كلمه» glued): the typo pass
// squeezes and removes spaces, so the marker is one substring.
const PRONOUNCE_ANY_JOINED_MARKERS = [
  "ايكلمه", "anyword", "irgendeinwort", "importequelmot", "importemot",
];
// Pronounce stems for the joined check (longest first — «انطق»
// contains «نطق», so removing «نطق» first would corrupt «انطقلي»).
const PRONOUNCE_JOINED_STEMS = [
  "aussprechen", "pronounce", "prononcer", "prononce", "aussprech", "sprich",
  "sagen", "dire", "dites", "تنطق", "ينطق", "هنطق", "انطق", "نطق",
  "say", "sag", "dis",
];
// Framing pieces for the joined check, squeezed + spaceless. Single
// letters («a», «n», «s») are deliberately NOT here: removing them
// would eat letters out of a real extra word («salam» → «lm»).
const PRONOUNCE_ANY_JOINED_FRAMING = [
  "بالعربي", "بالقبطي", "منفضلك", "لوسمحت", "please", "bitte", "coptic",
  "قبطي", "عربي", "ممكن", "عايز", "عاوز", "ازاي", "بوت", "ايه", "لي", "يا",
  "quel", "quelle", "aus", "einen", "einem", "einer", "eines", "eine", "و",
];
function matchPronounceAnyJoined(joined) {
  // «joined» is already squeezed, so a piece matches in its squeezed
  // form («ممكن» arrives as «مكن», «please» as «plese»,
  // «aussprechen» as «ausprechen»): match and remove both the piece
  // and its squeezed form.
  const variants = (pieces) => {
    const out = [];
    for (const piece of pieces) {
      out.push(piece);
      const sq = squeeze(piece);
      if (sq !== piece) out.push(sq);
    }
    return out;
  };
  if (!variants(PRONOUNCE_ANY_JOINED_MARKERS).some((marker) => joined.includes(marker))) return false;
  if (!variants(PRONOUNCE_JOINED_STEMS).some((stem) => stem.length >= 3 && joined.includes(stem))) return false;
  // Nothing left over except allowed framing: strip the marker, the
  // stem and the framing pieces (longest first) and require an empty
  // remainder — «انطقلي اي كلمه سلام» leaves «سلام» and is rejected,
  // while «ايه نطق كلمه سلام» never reaches here (no «ايكلمه»).
  let rest = joined;
  const removeAll = (pieces) => {
    for (const piece of [...variants(pieces)].sort((a, b) => b.length - a.length)) {
      rest = rest.split(piece).join("");
    }
  };
  removeAll(PRONOUNCE_ANY_JOINED_MARKERS);
  removeAll(PRONOUNCE_JOINED_STEMS);
  removeAll(PRONOUNCE_ANY_JOINED_FRAMING);
  return rest === "";
}

// ---------------------------------------------------------------------------
// Second-chance pass for typos and missing spaces («الكوود»,
// «عايزاتعلم»): squeeze repeated letters and re-check with spaces
// removed. It only re-runs the INTENT checks, never translate/meaning
// extraction — a typo'd dictionary word stays a dictionary word. It
// never runs on a dictionary question («يعني ايه تعلم») or on a
// «كلمه» pronunciation ask («ايه نطق كلمه X»).
// ---------------------------------------------------------------------------
// Substring matching needs long-enough words: a 1–2 letter context
// word («me», «t», «ou») is a substring of almost anything («me» is
// inside «name»), so the fallback ignores words shorter than 3 letters.
const joinedHasWord = (joined, words) =>
  words.some((word) => word.length >= 3 && joined.includes(squeeze(word)));
const joinedHasPhrase = (joined, phrases) =>
  phrases.some((phrase) => joined.includes(squeeze(phrase.replace(/\s+/gu, ""))));
// A context word that IS the trigger word («code» in its own context)
// must not satisfy both sides from the same substring — otherwise a
// bare «code» would match itself in the fallback.
const joinedWordContext = (joined, words, context) =>
  joinedHasWord(joined, words) &&
  joinedHasWord(joined, context.filter((word) => !words.includes(word)));

function matchFallback(normalized, tokens) {
  if (isDictionaryQuestion(tokens)) return null;
  const joined = squeeze(normalized.replace(/\s+/gu, ""));
  // pronounceAny with typos / missing spaces («انطقلي اي كلممه»,
  // «انطقليايكلمه»): BEFORE the guardrail below, which would return
  // null for a pronounce word + «كلمه».
  if (matchPronounceAnyJoined(joined)) {
    return { id: "pronounceAny", answer: FAQ_ANSWERS.pronounceAny };
  }
  if (
    hasWord(tokens, ["نطق", "انطق", "pronounce", "pronunciation", "aussprache", "prononciation", "prononcer"]) &&
    hasWord(tokens, ["كلمه", "word", "wort", "mot"])
  ) return null;
  // 0. code error in the exam (before get-code: the error wins)
  if (
    joinedHasPhrase(joined, CODE_ERROR_PHRASES) ||
    joinedWordContext(joined, CODE_ERROR_WORDS, CODE_ERROR_ERROR_WORDS)
  ) return { id: "codeError", answer: FAQ_ANSWERS.codeError };
  // 1. get-code
  if (
    joinedHasPhrase(joined, GETCODE_PHRASES) ||
    joinedWordContext(joined, GETCODE_WORDS, GETCODE_CONTEXT)
  ) return { id: "getcode" };
  // 2. certificate
  if (
    joinedHasPhrase(joined, CERTIFICATE_PHRASES) ||
    joinedWordContext(joined, CERTIFICATE_WORDS, CERTIFICATE_CONTEXT)
  ) return { id: "certificate" };
  // 3a. oral quiz (before electronic: «عايز أمتحن شفوي» is oral)
  if (
    joinedHasPhrase(joined, ORAL_PHRASES) ||
    joinedWordContext(joined, ORAL_WORDS, ORAL_CONTEXT)
  ) return { id: "oralQuiz" };
  // 3b. electronic exam — never the FINAL exam («النهائي»/«final»)
  if (
    !isFinalExam(tokens) &&
    (joinedHasPhrase(joined, EXAM_PHRASES) ||
      joinedWordContext(joined, EXAM_WORDS, EXAM_CONTEXT))
  ) return { id: "electronicExam" };
  // 3. learning
  if (
    joinedHasPhrase(joined, LEARNING_PHRASES) ||
    joinedWordContext(joined, LEARNING_WORDS, LEARNING_CONTEXT)
  ) return { id: "learning" };
  // 4. bot-info
  if (
    joinedHasPhrase(joined, BOTINFO_PHRASES) ||
    joinedWordContext(joined, BOTINFO_WORDS, BOTINFO_CONTEXT)
  ) return { id: "botinfo" };
  // 5. download
  if (
    joinedHasPhrase(joined, DOWNLOAD_PHRASES) ||
    (joinedHasWord(joined, DOWNLOAD_VERBS) && joinedHasWord(joined, DOWNLOAD_NOUNS)) ||
    (joinedHasWord(joined, ["احمل", "انزل", "حمل", "download"]) &&
      joinedHasWord(joined, DOWNLOAD_CONTEXT)) ||
    (joinedHasWord(joined, ["لينك", "رابط", "link", "lien", "links", "liens"]) &&
      joinedHasWord(joined, ["تحميل", "تطبيق", "برنامج", "app", "download", "telechargement", "herunterladen"]))
  ) return { id: "download" };
  // 5b. donate — multi-word phrases only: a single-word phrase
  // («تبرع») is a SUBSTRING of other bare words («متبرع» contains
  // «تبرع»), and a bare word must stay a dictionary search — the
  // exact bare forms are already handled by the whole-token check in
  // matchFaqInner. Word+context needs a real context word too, so a
  // bare «دعم» / «التبرعات» still falls through to the search.
  if (
    joinedHasPhrase(joined, DONATE_PHRASES.filter((phrase) => phrase.includes(" "))) ||
    joinedWordContext(joined, DONATE_WORDS, DONATE_CONTEXT)
  ) return { id: "donate", answer: FAQ_ANSWERS.donate };
  // 6. keyboard
  if (
    joinedHasPhrase(joined, KEYBOARD_PHRASES) ||
    joinedWordContext(joined, KEYBOARD_WORDS, KEYBOARD_CONTEXT) ||
    (joinedHasWord(joined, ["اكتب", "اكتبلي", "اكتبي", "write", "type", "schreiben", "schreib", "ecrire", "ecris"]) &&
      joinedHasWord(joined, ["بالقبطي", "قبطي", "قبطيه", "بالحروف", "coptic", "koptisch", "copte"]) &&
      !joinedHasWord(joined, NAME_WORDS))
  ) return { id: "keyboard" };
  // 7. name (the thing-noun guardrail reads the real tokens, whole-word,
  // so «بوتروس» never trips on «بوت»).
  if (
    (joinedHasWord(joined, NAME_VERBS) &&
      joinedHasWord(joined, NAME_WORDS) &&
      joinedHasWord(joined, NAME_COPTIC_WORDS)) ||
    (((joinedHasWord(joined, NAME_POSSESSIVE) &&
      joinedHasWord(joined, [...WANT, ...HOW])) ||
      joinedHasPhrase(joined, NAME_POSSESSIVE_PHRASES)) &&
      joinedHasWord(joined, NAME_COPTIC_WORDS)) ||
    (joinedHasWord(joined, NAME_NEED_VERBS.filter((verb) => !NAME_WORDS.includes(verb))) &&
      joinedHasWord(joined, NAME_WORDS) &&
      !hasWord(tokens, THING_NOUNS))
  ) return { id: "name" };
  return null;
}

function matchFaqInner(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  if (raw.startsWith("/")) return null;
  if (TAP_LABELS.has(raw)) return null;

  // «الكود؟» / «code?» — one word + a question mark is a question
  // about that thing (squeezed too, so «الكوود؟» counts).
  const questionOnly = raw.replace(/[؟?]+$/u, "").trim();
  if (questionOnly && questionOnly !== raw) {
    const qTokens = tokensOf(normalizeFaqText(questionOnly));
    if (qTokens.length === 1) {
      const hit = QUESTION_WORDS[qTokens[0]] ?? QUESTION_WORDS[squeeze(qTokens[0])];
      if (hit) return { id: hit, answer: FAQ_ANSWERS[hit] };
    }
  }

  const normalized = normalizeFaqText(raw);
  const tokens = tokensOf(normalized);
  if (!tokens.length) return null;

  // Slash rule: a bare command name (no «/») is a dictionary word —
  // it must NOT match any intent, not even through the typo fallback
  // below («getcode» holds both «code» and «get» as substrings).
  if (tokens.length === 1 && BARE_COMMAND_NAMES.has(tokens[0])) return null;

  // Bare donate word («تبرع» / «التبرع» / «donate», 10 Dec 2026): the
  // task list names these as triggers even bare — a bare word is
  // otherwise a dictionary lookup, so this exact whole-token check
  // runs before the single-word guardrail below. «متبرع» does not
  // match (different word). A dictionary question («معني تبرع») has
  // two tokens, so it never reaches this check — the meaning
  // extraction below claims it first.
  if (tokens.length === 1 && hasWord(tokens, DONATE_SINGLE_WORDS)) {
    return { id: "donate", answer: FAQ_ANSWERS.donate };
  }

  // --- Translate first: it can return null early (one word → dictionary).
  // A dictionary question wins over a translate verb that is not first
  // («يعني ايه ترجم» / «what does translate mean» are meaning questions,
  // not translate requests); a leading «ترجم» keeps its old priority.
  const translateWords = tokens.filter(isTranslateWord);
  const translateFirst = tokens.length > 0 && isTranslateWord(tokens[0]);
  if (translateWords.length > 0 && (translateFirst || !isDictionaryQuestion(tokens))) {
    // «عايز اتعلم الترجمه»: «ترجمه» here is the TOPIC (translation as a
    // subject), not a request to translate — let the learning intent win.
    const nounOnly = translateWords.every(isTranslateNoun);
    if (!(nounOnly && hasWord(tokens, LEARNING_WORDS))) {
      // A bare noun request («عايز ترجمة» / «ممكن ترجمه») names no word
      // at all: the want/how word is not content, so 0 content words → A8.
      const content = tokens.filter(
        (token) =>
          !isTranslateWord(token) &&
          !isLanguageWord(token) &&
          !isFillerWord(token) &&
          !(nounOnly && hasWord([token], [...WANT, ...HOW])),
      );
      // «ترجم اسمي» / «translate my name» is a name ask, not a
      // translation: the name intent owns the name word even when it
      // rides in as a translate content word. Same for two content
      // words when one of them is a name word («ترجم اسم مينا») —
      // unless the other word names a thing («ترجم اسم الكتاب» → A8).
      const isNameContentWord = (token) => hasWord([token], NAME_WORDS);
      if (content.length === 1 && isNameContentWord(content[0])) {
        return { id: "name" };
      }
      if (
        content.length === 2 &&
        content.some(isNameContentWord) &&
        !content.some((token) => hasWord([token], THING_NOUNS))
      ) {
        return { id: "name" };
      }
      if (content.length !== 1) {
        return { id: "translatePhrase", answer: FAQ_ANSWERS.translatePhrase };
      }
      // Exactly 1 content word: the DICTIONARY, not an FAQ reply.
      // Return the word itself so the caller searches THAT word
      // («ترجم سلام» searches «سلام» — searching the raw phrase would
      // return nothing). No FAQ answer is ever sent for this intent.
      return { id: "translateOneWord", word: content[0] };
    }
  }

  // --- Meaning of a word: «معنى كلمة X» → search X itself. ---
  const meaningWord = extractMeaningWord(tokens);
  if (meaningWord) return { id: "meaningWord", word: meaningWord };

  // Guardrail: a bare single word could be a dictionary lookup — but
  // the fallback still gets a look, because one TOKEN can hold a whole
  // question («عايزاتعلم»); the fallback needs a trigger word AND a
  // context word, so a bare dictionary word still falls through.
  if (tokens.length < 2) return matchFallback(normalized, tokens);

  // --- 0. code error in the exam (before get-code: the error wins) ---
  if (
    hasAnyPhrase(tokens, CODE_ERROR_PHRASES) ||
    wordContextMatch(tokens, CODE_ERROR_WORDS, CODE_ERROR_ERROR_WORDS)
  ) {
    return { id: "codeError", answer: FAQ_ANSWERS.codeError };
  }

  // --- 1. get-code ---
  if (
    hasAnyPhrase(tokens, GETCODE_PHRASES) ||
    wordContextMatch(tokens, GETCODE_WORDS, GETCODE_CONTEXT)
  ) {
    return { id: "getcode" };
  }

  // --- 2. certificate (before learning: see the order note above) ---
  if (
    hasAnyPhrase(tokens, CERTIFICATE_PHRASES) ||
    wordContextMatch(tokens, CERTIFICATE_WORDS, CERTIFICATE_CONTEXT)
  ) {
    return { id: "certificate" };
  }

  // --- 3a. oral quiz (before electronic: «عايز أمتحن شفوي» is oral) ---
  if (
    hasAnyPhrase(tokens, ORAL_PHRASES) ||
    wordContextMatch(tokens, ORAL_WORDS, ORAL_CONTEXT)
  ) {
    return { id: "oralQuiz" };
  }

  // --- 3b. electronic exam — never the FINAL exam («النهائي»/«final») ---
  if (
    !isFinalExam(tokens) &&
    (hasAnyPhrase(tokens, EXAM_PHRASES) ||
      wordContextMatch(tokens, EXAM_WORDS, EXAM_CONTEXT))
  ) {
    return { id: "electronicExam" };
  }

  // --- 2c. pronounce ANY word (before learning: «انطقلي اي كلمه»
  // is a pronounce ask, not the pronunciation-rules lesson) ---
  if (matchPronounceAnyTokens(tokens)) {
    return { id: "pronounceAny", answer: FAQ_ANSWERS.pronounceAny };
  }

  // --- 3. learning / levels / pronunciation rules ---
  if (
    hasAnyPhrase(tokens, LEARNING_PHRASES) ||
    (wordContextMatch(tokens, LEARNING_WORDS, LEARNING_CONTEXT) &&
      !(hasWord(tokens, ["نطق", "انطق", "pronounce", "pronunciation", "aussprache", "prononciation", "prononcer"]) &&
        hasWord(tokens, ["كلمه", "word", "wort", "mot"])))
  ) {
    return { id: "learning" };
  }

  // --- 4. what can the bot do / is it a bot or a person / its name ---
  if (
    hasAnyPhrase(tokens, BOTINFO_PHRASES) ||
    wordContextMatch(tokens, BOTINFO_WORDS, BOTINFO_CONTEXT) ||
    (hasWord(tokens, ["اسمك"]) && hasWord(tokens, ["ايه"]) && !isDictionaryQuestion(tokens))
  ) {
    return { id: "botinfo" };
  }

  // --- 5. app download ---
  if (
    hasAnyPhrase(tokens, DOWNLOAD_PHRASES) ||
    (hasWord(tokens, DOWNLOAD_VERBS) && hasWord(tokens, DOWNLOAD_NOUNS)) ||
    (hasWord(tokens, ["احمل", "انزل", "حمل", "download"]) &&
      hasWord(tokens, DOWNLOAD_CONTEXT) &&
      !isDictionaryQuestion(tokens)) ||
    (hasWord(tokens, ["لينك", "رابط", "link", "lien", "links", "liens"]) &&
      hasWord(tokens, ["تحميل", "تطبيق", "برنامج", "app", "download", "telechargement", "herunterladen"]))
  ) {
    return { id: "download" };
  }

  // --- 5b. donate (10 Dec 2026): the canonical donate text, one
  // plain-text message. A bare «تبرع» / «donate» was already handled
  // above (single-token check); here the phrases and word+context
  // cover the multi-word asks. «i need support» (no dictionary word)
  // must NOT match: «support» is phrase-only, never a trigger word.
  if (
    hasAnyPhrase(tokens, DONATE_PHRASES) ||
    wordContextMatch(tokens, DONATE_WORDS, DONATE_CONTEXT)
  ) {
    return { id: "donate", answer: FAQ_ANSWERS.donate };
  }

  // --- 6. Coptic keyboard ---
  if (
    hasAnyPhrase(tokens, KEYBOARD_PHRASES) ||
    wordContextMatch(tokens, KEYBOARD_WORDS, KEYBOARD_CONTEXT) ||
    // «عايز اكتب بالقبطي» / «ازاي اكتب قبطي» / «how do I type in
    // Coptic»: writing in Coptic is the keyboard — but a NAME word
    // («اكتب اسمي بالقبطي») belongs to the name intent below, so the
    // name words exclude it here.
    (hasWord(tokens, ["اكتب", "اكتبلي", "اكتبي", "write", "type", "schreiben", "schreib", "ecrire", "ecris"]) &&
      hasWord(tokens, ["بالقبطي", "قبطي", "قبطيه", "بالحروف", "coptic", "koptisch", "copte"]) &&
      !hasWord(tokens, NAME_WORDS))
  ) {
    return { id: "keyboard" };
  }

  // --- 7. write my name in Coptic ---
  if (
    (hasWord(tokens, NAME_VERBS) &&
      hasWord(tokens, NAME_WORDS) &&
      hasWord(tokens, NAME_COPTIC_WORDS)) ||
    // «عايز اسمي بالقبطي» / «اسمي بالقبطي ايه»: a possessive name word
    // + Coptic with a question word needs no «اكتب». The Latin twins
    // («my name in Coptic», «mein Name auf Koptisch», «mon nom en
    // copte») need no verb at all — the possessive phrase + Coptic is
    // the ask by itself.
    (((hasWord(tokens, NAME_POSSESSIVE) &&
      hasWord(tokens, [...WANT, ...HOW])) ||
      hasAnyPhrase(tokens, NAME_POSSESSIVE_PHRASES)) &&
      hasWord(tokens, NAME_COPTIC_WORDS)) ||
    // «محتاج اسم مينا» / «عايز اسمي» / «I need the name Mina»: a
    // want/need verb + a name word names a PERSON — unless the name
    // word belongs to a thing («عايز اسم الدرس» is excluded by
    // THING_NOUNS; it still reaches learning via «درس» above).
    (hasWord(tokens, NAME_NEED_VERBS) &&
      hasWord(tokens, NAME_WORDS) &&
      !hasWord(tokens, THING_NOUNS))
  ) {
    return { id: "name" };
  }

  // Second-chance pass: typos and missing spaces («الكوود»، «عايزاتعلم»).
  return matchFallback(normalized, tokens);
}

// ---------------------------------------------------------------------------
// Name extraction for the name intent: the content words left after
// removing every framing word (want/need verbs, «اسم»/«name», «بالقبطي»,
// translate words, language words, articles, pronouns). «محتاج اسم
// مينا» → «مينا»; «اكتبلي اسم روماني صفوت» → «روماني صفوت» (a
// two-part name stays whole — user 8 Dec 2026); «عايز اسمي» → null
// (no name in the message — the caller falls back to the registered
// name, else asks directly).
// Possessive/kinship words («اسمي», «امي», «ابي») are framing, not names.
// The clitic check strips a leading «و» and the article prefixes
// («ال»/«بال»/«لل») only to TEST membership — the returned name is the
// original token, so a real name starting with «و» («وليد») or «ب»
// («باسم») is never corrupted.
// ---------------------------------------------------------------------------
const NAME_EXTRACT_SKIP = new Set([
  ...NAME_VERBS, ...NAME_WORDS, ...NAME_POSSESSIVE, ...NAME_COPTIC_WORDS,
  ...NAME_NEED_VERBS, ...WANT, ...HOW,
  "حروف", "حرف", "ده", "دي", "دا",
  "the", "a", "an", "my", "me", "i",
  "den", "der", "die", "das", "dem", "des", "ein", "eine", "einen", "einer", "einem",
  "meinen", "mein", "meine", "meiner",
  "mon", "ma", "mes", "ton", "ta", "tes", "son", "sa", "ses",
  "le", "la", "les", "du", "de", "au", "aux", "en", "a",
  "auf", "in", "zu", "von", "pour", "avec",
  "j", "ai", "je", "tu", "il", "elle", "nous", "vous", "ils", "elles",
  "ich", "er", "sie", "es", "wir", "ihr", "mich", "dich", "mir", "dir",
  "bitte", "please", "s", "te",
]);
const stripNameClitic = (token) => {
  const noWaw = token.startsWith("و") ? token.slice(1) : token;
  return noWaw.replace(/^(بال|لل|ال)/u, "");
};
function isNameExtractSkip(token) {
  if (NAME_EXTRACT_SKIP.has(token) || NAME_EXTRACT_SKIP.has(stripNameClitic(token))) return true;
  if (isTranslateWord(token) || isTranslateNoun(token)) return true;
  if (isLanguageWord(token)) return true;
  return false;
}
export function extractFaqName(tokens) {
  // Multi-word names (user 8 Dec 2026: «روماني صفوت» is two parts, the
  // bot must write both): the content words, joined with spaces, up to
  // the converter's 4-word limit. The name ENDS at the first stop word
  // («محتاج اسم مينا ضروري» → «مينا», «اكتبلي اسم روماني صفوت لو
  // سمحت» → «روماني صفوت»); a thing noun anywhere in it («اسم الدرس»)
  // is not a person, so the whole extraction is null.
  const content = (tokens ?? []).filter((token) => !isNameExtractSkip(token));
  const words = [];
  for (const token of content) {
    if (NAME_EXTRACT_STOP.has(token)) break;
    words.push(token);
  }
  if (words.length < 1 || words.length > 4) return null;
  if (words.some((word) => !/[\p{L}]/u.test(word) || word.length < 2)) return null;
  if (words.some((word) => hasWord([word], THING_NOUNS))) return null;
  // Latin names go out capitalized («mina» → «Mina», «romany safwat» →
  // «Romany Safwat») so the transliterator capitalizes the Coptic
  // first letter, like known names.
  return words
    .map((word) => (/^[a-z]/u.test(word) ? word[0].toUpperCase() + word.slice(1) : word))
    .join(" ");
}

// Words that END a name in the message: urgency, politeness, prepositions
// and question words that trail the name («ضروري», «لو سمحت», «من فضلك»).
// «و» (and) also ends it — «مينا وصفوت» names two people, not one name.
const NAME_EXTRACT_STOP = new Set([
  "ضروري", "لو", "سمحت", "فضلك", "من", "في", "على", "عن", "مع", "او", "و", "يا", "بوت",
  "please", "bitte",
]);

// The matcher itself only detects the name intent; the extracted name
// rides on the result so the caller can answer with the Coptic name
// directly instead of pointing at /copticname.
export function matchFaq(text) {
  const result = matchFaqInner(text);
  if (!result || result.id !== "name") return result;
  return { ...result, name: extractFaqName(tokensOf(normalizeFaqText(text))) };
}
