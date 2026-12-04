// Emoji-only reply (Telegram only, 4 Dec 2026, user order).
// A message consisting ONLY of emoji(s) — one emoji, the same emoji
// repeated, or several different emojis (first one wins) — gets the
// Coptic word for that emoji as the bot's normal word card (option 1).
// An unmapped emoji gets the emoji mirrored + the guide line (option 2).
// The check runs AFTER the name gate and the FAQ matcher and BEFORE the
// dictionary search; emoji + text is NOT emoji-only and searches normally.
//
// The map below is copied VERBATIM from ~/workspace/emoji-coptic-map.json
// (45 emoji keys -> 30 distinct Coptic words, verified 2026-12-04 against
// dictionary.json by the coordinator). Do NOT re-derive the words.
// record_id is a HINT only: dictionary.json has 1,365 duplicated ids and
// homographs (same Coptic spelling, different senses), so the word is
// identified by its Coptic spelling + meaning_must_contain, never by id
// alone. The reply MUST contain the meaning_must_contain keyword
// (compared diacritic-insensitively — Arabic meanings carry tashkeel).
import records from "../data/dictionary.json" with { type: "json" };

export const EMOJI_FALLBACK_TEXT = "اكتبلي كلمة وأنا أجيبلك معناها ونطقها";

export const EMOJI_COPTIC_MAP = {
  "❤": { coptic: "ⲁⲅⲁⲡⲏ", coptic_full: "ⲁⲅⲁⲡⲏ (ⲧ)", meaning: "محبة، وليمة محبة، حبّ، مودَّة", meaning_must_contain: "محبة", kind: "اسم مؤنث", record_id: 25373 },
  "🧡": { coptic: "ⲁⲅⲁⲡⲏ", coptic_full: "ⲁⲅⲁⲡⲏ (ⲧ)", meaning: "محبة، وليمة محبة، حبّ، مودَّة", meaning_must_contain: "محبة", kind: "اسم مؤنث", record_id: 25373 },
  "💛": { coptic: "ⲁⲅⲁⲡⲏ", coptic_full: "ⲁⲅⲁⲡⲏ (ⲧ)", meaning: "محبة، وليمة محبة، حبّ، مودَّة", meaning_must_contain: "محبة", kind: "اسم مؤنث", record_id: 25373 },
  "💚": { coptic: "ⲁⲅⲁⲡⲏ", coptic_full: "ⲁⲅⲁⲡⲏ (ⲧ)", meaning: "محبة، وليمة محبة، حبّ، مودَّة", meaning_must_contain: "محبة", kind: "اسم مؤنث", record_id: 25373 },
  "💙": { coptic: "ⲁⲅⲁⲡⲏ", coptic_full: "ⲁⲅⲁⲡⲏ (ⲧ)", meaning: "محبة، وليمة محبة، حبّ، مودَّة", meaning_must_contain: "محبة", kind: "اسم مؤنث", record_id: 25373 },
  "💜": { coptic: "ⲁⲅⲁⲡⲏ", coptic_full: "ⲁⲅⲁⲡⲏ (ⲧ)", meaning: "محبة، وليمة محبة، حبّ، مودَّة", meaning_must_contain: "محبة", kind: "اسم مؤنث", record_id: 25373 },
  "🖤": { coptic: "ⲁⲅⲁⲡⲏ", coptic_full: "ⲁⲅⲁⲡⲏ (ⲧ)", meaning: "محبة، وليمة محبة، حبّ، مودَّة", meaning_must_contain: "محبة", kind: "اسم مؤنث", record_id: 25373 },
  "🤍": { coptic: "ⲁⲅⲁⲡⲏ", coptic_full: "ⲁⲅⲁⲡⲏ (ⲧ)", meaning: "محبة، وليمة محبة، حبّ، مودَّة", meaning_must_contain: "محبة", kind: "اسم مؤنث", record_id: 25373 },
  "😍": { coptic: "ⲁⲅⲁⲡⲏ", coptic_full: "ⲁⲅⲁⲡⲏ (ⲧ)", meaning: "محبة، وليمة محبة، حبّ، مودَّة", meaning_must_contain: "محبة", kind: "اسم مؤنث", record_id: 25373 },
  "🙏": { coptic: "ⲡⲣⲟⲥⲉⲩⲭⲏ", coptic_full: "ⲡⲣⲟⲥⲉⲩⲭⲏ (ⲧ)", meaning: "صلاة، طلبة، تضرُّع، توسُّل، طَلَب، دُعاء، التماس، ترجِّي", meaning_must_contain: "صلاة", kind: "اسم مؤنث", record_id: 29740 },
  "🤲": { coptic: "ⲡⲣⲟⲥⲉⲩⲭⲏ", coptic_full: "ⲡⲣⲟⲥⲉⲩⲭⲏ (ⲧ)", meaning: "صلاة، طلبة، تضرُّع، توسُّل، طَلَب، دُعاء، التماس، ترجِّي", meaning_must_contain: "صلاة", kind: "اسم مؤنث", record_id: 29740 },
  "😂": { coptic: "ⲥⲱⲃⲓ", coptic_full: "ⲥⲱⲃⲓ (ⲡ)", meaning: "ضَحِك، تهريج، لَعِب، سُخرية، هُزْء، شماتة", meaning_must_contain: "ضحك", kind: "اسم مذكر", record_id: 31002, note: "noun \"laughter\"; the verb ⲥⲱⲃⲓ (id 8371, \"ضَحِكَ\") is the same word, first in file order" },
  "😊": { coptic: "ⲉⲣⲟⲩⲟⲧ", coptic_full: "ⲉⲣⲟⲩⲟⲧ (ⲡ)", meaning: "بَهجة، سرور، فرح، لَذَة، بَهاء، انبساط، نشاط، انتعاش، هِمَّة، حَماس، حَماسة، ازدهار، خصب", meaning_must_contain: "فرح", kind: "اسم مذكر", record_id: 26519, note: "noun (ⲡ); the verb ⲉⲣⲟⲩⲟⲧ (id 2322) is the same word" },
  "😭": { coptic: "ⲉⲣⲙⲱⲟⲩⲓ̀", coptic_full: "ⲉⲣⲙⲱⲟⲩⲓ̀ (ⲛ)", meaning: "دموع، عبَرات", meaning_must_contain: "دموع", kind: "اسم جمع", record_id: 26517 },
  "😢": { coptic: "ⲉⲣⲙⲱⲟⲩⲓ̀", coptic_full: "ⲉⲣⲙⲱⲟⲩⲓ̀ (ⲛ)", meaning: "دموع، عبَرات", meaning_must_contain: "دموع", kind: "اسم جمع", record_id: 26517 },
  "👍": { coptic: "ⲛⲁⲛⲉ", coptic_full: "ⲛⲁⲛⲉ", meaning: "جيِّد، حسن، جميل، طيِّب، صالِح", meaning_must_contain: "جيد", kind: "صفة، صيغة ضميرية يأتي بعدها ضمير مفعول", record_id: 5778, note: "first file-order sense; later same-spelling records are other senses" },
  "⛪": { coptic: "ⲉⲕⲕ̀ⲗⲏⲥⲓⲁ", coptic_full: "ⲉⲕⲕ̀ⲗⲏⲥⲓⲁ (ⲧ)", meaning: "كنيسة، جماعة مصلِّين، المؤمنون، اجتماع", meaning_must_contain: "كنيسة", kind: "اسم مؤنث", record_id: 26347, note: "stored spelling carries a combining grave: ⲉⲕⲕ̀ⲗⲏⲥⲓⲁ" },
  "✝": { coptic: "ⲥⲧⲁⲩⲣⲟⲥ", coptic_full: "ⲥⲧⲁⲩⲣⲟⲥ (ⲡ)", meaning: "صَلِيب", meaning_must_contain: "صليب", kind: "اسم مذكر", record_id: 30880, note: "key is ✝ (U+271D); user sends ✝️ = ✝ + VS16, stripped before lookup" },
  "📖": { coptic: "ⲃⲓⲃⲗⲓⲟⲛ", coptic_full: "ⲃⲓⲃⲗⲓⲟⲛ (ⲡ)", meaning: "كتاب، سِفر، دَرْج، وثيقة", meaning_must_contain: "كتاب", kind: "اسم مذكر", record_id: 26060 },
  "🕊": { coptic: "ϭⲣⲟⲙⲡⲓ", coptic_full: "ϭⲣⲟⲙⲡⲓ (ⲧ)", meaning: "حَمامة (طائر)", meaning_must_contain: "حمامة", kind: "اسم مؤنث", record_id: 33814, note: "key is 🕊 (U+1F54A); VS16 stripped" },
  "☀": { coptic: "ⲣⲏ", coptic_full: "ⲣⲏ (ⲡ)", meaning: "شَمس، نجم مضيء", meaning_must_contain: "شمس", kind: "اسم مذكر", record_id: 34030, note: "key is ☀ (U+2600); VS16 stripped" },
  "🌙": { coptic: "ⲓⲟϩ", coptic_full: "ⲓⲟϩ (ⲡ)", meaning: "قَمَر، هلال، بدر تَمَّ، شهر قمري", meaning_must_contain: "قمر", kind: "اسم مذكر", record_id: 27073 },
  "⭐": { coptic: "ⲁⲥⲧⲣⲟⲛ", coptic_full: "ⲁⲥⲧⲣⲟⲛ (ⲡ)", meaning: "نجم، كوكبة، نجوم متألِّقة", meaning_must_contain: "نجم", kind: "اسم مذكر", record_id: 25829 },
  "🌟": { coptic: "ⲁⲥⲧⲣⲟⲛ", coptic_full: "ⲁⲥⲧⲣⲟⲛ (ⲡ)", meaning: "نجم، كوكبة، نجوم متألِّقة", meaning_must_contain: "نجم", kind: "اسم مذكر", record_id: 25829 },
  "💧": { coptic: "ⲙⲱⲟⲩ", coptic_full: "ⲙⲱⲟⲩ (ⲡ)", meaning: "ماء، ارتفاع الماء، رَيّ، عصير، خلاصة الشيء المغلي، بول", meaning_must_contain: "ماء", kind: "اسم مذكر", record_id: 28999 },
  "🔥": { coptic: "ⲭ̀ⲣⲱⲙ", coptic_full: "ⲭ̀ⲣⲱⲙ (ⲡ)", meaning: "نار، سَعِير، حَرارَة، نارِيّ", meaning_must_contain: "نار", kind: "اسم مذكر", record_id: 31849, note: "stored spelling carries a combining grave: ⲭ̀ⲣⲱⲙ" },
  "🍞": { coptic: "ⲁⲣⲧⲟⲥ", coptic_full: "ⲁⲣⲧⲟⲥ (ⲡ)", meaning: "خُبز، رَغيف، خُبزة", meaning_must_contain: "خبز", kind: "اسم مذكر", record_id: 25772 },
  "🐟": { coptic: "ⲧⲉⲃⲧ", coptic_full: "ⲧⲉⲃⲧ (ⲡ)", meaning: "سَمَك", meaning_must_contain: "سمك", kind: "اسم مذكر", record_id: 31199 },
  "🌸": { coptic: "ⲟⲩⲉⲣⲧ", coptic_full: "ⲟⲩⲉⲣⲧ (ⲡ)", meaning: "وَردة، زَهرة، وَرد", meaning_must_contain: "زهرة", kind: "اسم مذكر", record_id: 26024 },
  "🌺": { coptic: "ⲟⲩⲉⲣⲧ", coptic_full: "ⲟⲩⲉⲣⲧ (ⲡ)", meaning: "وَردة، زَهرة، وَرد", meaning_must_contain: "زهرة", kind: "اسم مذكر", record_id: 26024 },
  "👑": { coptic: "ⲟⲩⲣⲟ", coptic_full: "ⲟⲩⲣⲟ (ⲡ)", meaning: "مَلِك، سلطان", meaning_must_contain: "ملك", kind: "اسم مذكر", record_id: 29442 },
  "🏠": { coptic: "ⲁⲟⲩⲏⲧ", coptic_full: "ⲁⲟⲩⲏⲧ (ⲡ)", meaning: "دَيْر للرهبان، مسكن، إقامة، بيت، منزل، قلاية، مكوث، صفّ، فرقة، حزب، جماعة", meaning_must_contain: "بيت", kind: "اسم مذكر", record_id: 25356 },
  "🌍": { coptic: "ⲕⲟⲥⲙⲟⲥ", coptic_full: "ⲕⲟⲥⲙⲟⲥ (ⲡ)", meaning: "عالَم، دنيا، عالَم مادِّي، الجنس البشري، الكون، زينة، زخرف، تزيين، حِلْية", meaning_must_contain: "عالم", kind: "اسم مذكر", record_id: 27465 },
  "🌎": { coptic: "ⲕⲟⲥⲙⲟⲥ", coptic_full: "ⲕⲟⲥⲙⲟⲥ (ⲡ)", meaning: "عالَم، دنيا، عالَم مادِّي، الجنس البشري، الكون، زينة، زخرف، تزيين، حِلْية", meaning_must_contain: "عالم", kind: "اسم مذكر", record_id: 27465 },
  "🌏": { coptic: "ⲕⲟⲥⲙⲟⲥ", coptic_full: "ⲕⲟⲥⲙⲟⲥ (ⲡ)", meaning: "عالَم، دنيا، عالَم مادِّي، الجنس البشري، الكون، زينة، زخرف، تزيين، حِلْية", meaning_must_contain: "عالم", kind: "اسم مذكر", record_id: 27465 },
  "🍷": { coptic: "ⲏⲣⲡ", coptic_full: "ⲏⲣⲡ (ⲡ)", meaning: "خَمْر، نبيذ، شراب، مشروب", meaning_must_contain: "خمر", kind: "اسم مذكر", record_id: 26741 },
  "💡": { coptic: "ⲫⲱⲥ", coptic_full: "ⲫⲱⲥ", meaning: "نور، ضوء، ضياء، مصباح، مِشعَل، كشَّاف، فانوس، منارة", meaning_must_contain: "نور", kind: "اسم مذكر", record_id: 9251, note: "first file-order sense; the second same-spelling record is a pronoun" },
  "🐑": { coptic: "ⲁⲙⲛⲟⲥ", coptic_full: "ⲁⲙⲛⲟⲥ (ⲡ)", meaning: "حَمَل، خروف صغير", meaning_must_contain: "حمل", kind: "اسم مذكر", record_id: 25571 },
  "😴": { coptic: "ⲕⲁⲧⲁⲛⲩⲝⲓⲥ", coptic_full: "ⲕⲁⲧⲁⲛⲩⲝⲓⲥ (ⲧ)", meaning: "تَخشُّع، وَرَع، ذهول، سُبات، نوم، هجوع، غيبوبة، خَبَل", meaning_must_contain: "نوم", kind: "اسم مؤنث", record_id: 27204 },
  "🎵": { coptic: "ϩⲱⲇⲏ", coptic_full: "ϩⲱⲇⲏ (ⲧ)", meaning: "تسبحة، ترتيلة، ترنيمة، أغنية، لَحْن، قصيدة", meaning_must_contain: "ترنيمة", kind: "اسم مذكر", record_id: 31912 },
  "🎶": { coptic: "ϩⲱⲇⲏ", coptic_full: "ϩⲱⲇⲏ (ⲧ)", meaning: "تسبحة، ترتيلة، ترنيمة، أغنية، لَحْن، قصيدة", meaning_must_contain: "ترنيمة", kind: "اسم مذكر", record_id: 31912 },
  "🕯": { coptic: "ⲗⲁⲙⲡⲁⲥ", coptic_full: "ⲗⲁⲙⲡⲁⲥ (ⲡ)", meaning: "مصباح، لَمبة، فانوس", meaning_must_contain: "مصباح", kind: "اسم مذكر", record_id: 27613, note: "key is 🕯 (U+1F56F); VS16 stripped" },
  "😇": { coptic: "ⲁⲅⲅⲉⲗⲟⲥ", coptic_full: "ⲁⲅⲅⲉⲗⲟⲥ (ⲡ)", meaning: "مَلاك، رَسول", meaning_must_contain: "ملاك", kind: "اسم مذكر", record_id: 25379 },
  "🌊": { coptic: "ⲓⲟⲙ", coptic_full: "ⲓⲟⲙ (ⲡ)", meaning: "بَحْر، يَمّ", meaning_must_contain: "بحر", kind: "اسم مذكر", record_id: 27063, note: "id 27063 is duplicated (sea + winepress); identify by coptic + meaning, first file-order sense is the sea" },
  "🍯": { coptic: "ⲙⲉⲗⲓ", coptic_full: "ⲙⲉⲗⲓ", meaning: "عسل، شَهْد", meaning_must_contain: "عسل", kind: "اسم مذكر", record_id: 4794 },
};

// Normalization: strip U+FE0F (variation selector) and skin-tone modifiers
// U+1F3FB-U+1F3FF, so ❤️ and ❤ and 👍🏽 all match the same key.
export function normalizeEmoji(value) {
  return String(value ?? "").replace(/\uFE0F/gu, "").replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "");
}

const EMOJI_CHAR = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

function graphemeClusters(text) {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    return [...new Intl.Segmenter("und", { granularity: "grapheme" }).segment(text)].map((part) => part.segment);
  }
  return [...text];
}

// One grapheme cluster made only of emoji: pictographs / flags, plus the
// combining pieces (VS16, skin tones, ZWJ). A ZWJ sequence (❤️‍🔥,
// 👨‍👩‍👧) IS one cluster here, so it counts as emoji-only — but it is NOT
// a single emoji and has no map key, so the caller falls back to option 2.
function isEmojiCluster(cluster) {
  const stripped = cluster.replace(/\uFE0F/gu, "").replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "").replace(/\u200D/gu, "");
  if (!stripped) return false;
  return [...stripped].every((char) => EMOJI_CHAR.test(char));
}

// The message is emoji-only: every grapheme cluster is an emoji (one emoji,
// the same emoji repeated, or several different emojis — first one wins).
// Returns { emoji, normalized } for the FIRST emoji, or null. Emoji + text
// (e.g. «سلام ❤️») is NOT emoji-only and returns null.
export function parseEmojiOnly(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return null;
  const clusters = graphemeClusters(trimmed);
  if (!clusters.length || !clusters.every(isEmojiCluster)) return null;
  const emoji = clusters[0];
  return { emoji, normalized: normalizeEmoji(emoji) };
}

// Same folding as the bot's normalize(): NFKC + lowercase, Arabic tashkeel
// and Coptic combining marks stripped, whitespace collapsed — so the
// meaning keyword matches diacritic-insensitively.
const MARK_CHARS_ALL = /[\u0300-\u036f\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06edـ]/gu;
const foldText = (value) => String(value ?? "").normalize("NFKC").toLowerCase().replace(MARK_CHARS_ALL, "").replace(/\s+/gu, " ").trim();
// Headwords carry a gender/article marker, e.g. "ⲁⲅⲁⲡⲏ (ⲧ)"; the map
// holds the bare word, so the marker is stripped before comparing.
const bareCoptic = (value) => foldText(value).replace(/\s*\([^)]*\)/gu, " ").replace(/\s+/gu, " ").trim();
// Same split as the bot's splitMeaning(): Arabic or Latin comma.
const splitMeaning = (value) => String(value ?? "").split(/\s*[،,]\s*/u).map((part) => part.trim()).filter(Boolean);

// Resolve a (normalized) emoji to its mapped word: the FIRST file-order
// record for that Coptic spelling whose meaning carries the mapped keyword,
// plus the meaning part holding the keyword — so the word card shows the
// mapped sense first, even for homographs whose first record is another
// sense (e.g. 😊 ⲉⲣⲟⲩⲟⲧ: the verb record comes first, the noun with
// «فرح» is the keyword record). Returns null for an unmapped emoji, or
// when no record carries the keyword (that emoji must then fall back).
export function resolveEmojiWord(emoji) {
  const entry = EMOJI_COPTIC_MAP[normalizeEmoji(emoji)];
  if (!entry) return null;
  const target = foldText(entry.coptic);
  const keyword = foldText(entry.meaning_must_contain);
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (bareCoptic(record.coptic) !== target) continue;
    const parts = splitMeaning(record.meaning);
    const part = parts.findIndex((item) => foldText(item).includes(keyword));
    if (part >= 0) return { ...entry, index, part, record };
  }
  return null;
}

// Option 2 fallback: mirror the user's emoji + the guide line, verbatim.
export function emojiFallbackReply(emoji) {
  return `${emoji} ${EMOJI_FALLBACK_TEXT}`;
}
