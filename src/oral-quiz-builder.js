// Oral-quiz builder (/addquiz) — admin-only, Telegram only (2026-11-29).
//
// The admin builds an oral quiz himself, from the bot, for any lesson with
// a ورقة شفوي — no more sending voices to the assistant per lesson:
//   /addquiz → pick a lesson → send the Coptic word → send its 3
//   pronunciations (1 correct + 2 wrong, his own voice) → tap which one
//   is correct → "➕ كلمة تانية" or "✅ خلصت".
//
// Storage: the Worker has NO R2 write binding (lesson media is uploaded
// to R2 from the VM, never from the Worker), so builder audio lives in
// the UserStore DO as base64 — one key per variant (see quizAudioKey in
// src/oral-quiz.js), ~11 KB each, far under the 128 KB per-value limit.
// The lesson record (word list, text only) is the DO key from
// quizDataKey(); files[0] is always the correct pronunciation. The quiz
// engine (src/oral-quiz.js loadQuizLesson) reads the DO record first and
// falls back to the bundled L1_03 JSON when a lesson has none — so the
// builder costs 0 Worker requests, same as the quiz itself: everything
// runs through the poller inside the DO, and builder words add no R2
// reads at all.
//
// Builder state lives on the user record as `oralQuizBuild`:
//   { step, lessonId, word, wordId, audioKeys }
// Steps: "lesson" → "word" → "voice1" → "voice2" → "voice3" → "correct"
// → "more" (loop back to "word", or finish). /cancel clears it and
// deletes any audio keys saved so far for the unfinished word.

import { LEARN_LEVELS } from "./learn-manifest.js";
import { lessonHasOral, oralLessonTitle } from "./oral-attendance.js";
import { ORAL_QUIZ_POLL_OPTIONS, quizAudioKey, quizDataKey, bytesToBase64, base64ToBytes, loadQuizData, saveQuizData, fetchVariantAudio, quizWordUrl } from "./oral-quiz.js";

export const ORAL_QUIZ_BUILD_MORE_BUTTON = "➕ كلمة تانية";
export const ORAL_QUIZ_BUILD_DONE_BUTTON = "✅ خلصت";
export const ORAL_QUIZ_BUILD_CANCEL_TEXT = "✅ تم إلغاء إضافة اختبار الشفوي.";
export const ORAL_QUIZ_BUILD_STEPS = ["lesson", "word", "voice1", "voice2", "voice3", "correct", "more"];
export const ORAL_QUIZ_BUILD_VOICE_STEPS = ["voice1", "voice2", "voice3"];

export function newBuildState() {
  return { step: "lesson", lessonId: null, word: null, wordId: null, audioKeys: [] };
}

// Lessons the admin can add a quiz to: every lesson with a ورقة شفوي
// (15, L1 03–17). Label is "level — title", unique across lessons.
export function oralQuizLessonOptions(levels = LEARN_LEVELS) {
  const options = [];
  for (const level of levels ?? []) {
    for (const lesson of level?.lessons ?? []) {
      if (lessonHasOral(lesson)) options.push({ id: lesson.id, label: oralLessonTitle(lesson.id, levels) });
    }
  }
  return options;
}

export function buildLessonPickerKeyboard(levels = LEARN_LEVELS) {
  const rows = [];
  const options = oralQuizLessonOptions(levels);
  for (let i = 0; i < options.length; i += 2) {
    rows.push(options.slice(i, i + 2).map((o) => ({ text: o.label })));
  }
  return { keyboard: rows, resize_keyboard: true };
}

export function buildCorrectPickerKeyboard() {
  return { keyboard: [ORAL_QUIZ_POLL_OPTIONS.map((text) => ({ text }))], resize_keyboard: true };
}

export function buildMoreKeyboard() {
  return { keyboard: [[{ text: ORAL_QUIZ_BUILD_MORE_BUTTON }], [{ text: ORAL_QUIZ_BUILD_DONE_BUTTON }]], resize_keyboard: true };
}

export function buildWordPromptText(lessonLabel, existingCount = 0) {
  const have = existingCount > 0
    ? `درس «${lessonLabel}» فيه ${existingCount} كلمة للاختبار دلوقتي.`
    : `درس «${lessonLabel}» لسه مفيهوش كلمات للاختبار.`;
  return `📖 ${have}\n\nابعت الكلمة بالقبطي:`;
}

export function buildVoicePromptText(word, n) {
  const ordinal = n === 1 ? "الأول" : n === 2 ? "التاني" : "التالت";
  return `🎙 ابعت النطق ${ordinal} لكلمة ${word}:`;
}

export function buildCorrectPromptText(word) {
  return `أنهي واحد في التلاتة هو النطق الصح لكلمة ${word}؟`;
}

export function buildVoiceRejectedText(word, n, reason) {
  if (reason === "short") return `⚠️ التسجيل قصير جدًا — ابعت النطق تاني لكلمة ${word}.`;
  if (reason === "long") return `⚠️ التسجيل طويل جدًا — ابعت النطق مرة واحدة بس لكلمة ${word}.`;
  return `⚠️ التسجيل مش واضح — ابعت النطق تاني لكلمة ${word}.`;
}

export function buildSavedText(word, lessonLabel, totalWords) {
  return `✅ اتحفظت كلمة ${word} في درس «${lessonLabel}» — بقى فيه ${totalWords} كلمة للاختبار.`;
}

export function buildDoneText(lessonLabel, totalWords) {
  return `🏁 خلصت! درس «${lessonLabel}» فيه ${totalWords} كلمة للاختبار الشفوي — جرّبه من زرار «🎙 اختبار الشفوي» في الدرس أو بـ /oralquiz.`;
}

// ---- Quiz editor (/editquiz) ---------------------------------------------
// The admin replaces one of a word's 3 pronunciations or deletes the
// whole word. Replacing keeps the slot's role: slot 0 (files[0]) is
// always the correct one, slots 1–2 are the wrong ones — a new voice in
// a slot takes that slot's role, so the admin never re-picks correct.
// A bundled (R2) word is materialized to the DO first: its 3 variants
// are downloaded into DO keys and the word becomes source "do"; deleting
// a bundled word just drops it from the record (its R2 files stay in
// the bucket, unreferenced). A word with fewer than 3 voices cannot be
// quizzed, so there is no delete-one-voice — only delete-the-word.

export const ORAL_QUIZ_EDIT_REPLACE_BUTTON = "🔁 بدّل نطق";
export const ORAL_QUIZ_EDIT_DELETE_BUTTON = "🗑 احذف الكلمة";
export const ORAL_QUIZ_EDIT_DONE_BUTTON = "✅ خلصت";
export const ORAL_QUIZ_EDIT_CONFIRM_DELETE_BUTTON = "✅ احذفها";
export const ORAL_QUIZ_EDIT_KEEP_BUTTON = "❌ إلغاء";
export const ORAL_QUIZ_EDIT_CANCEL_TEXT = "✅ تم إلغاء تعديل اختبار الشفوي.";

export function newEditState() {
  return { step: "lesson", lessonId: null, lessonTitle: null, wordId: null, word: null, slot: null };
}

export function slotLabel(slot) {
  return ORAL_QUIZ_POLL_OPTIONS[slot] ?? "";
}

export function buildWordPickerKeyboard(words) {
  const rows = [];
  const list = Array.isArray(words) ? words : [];
  for (let i = 0; i < list.length; i += 2) {
    rows.push(list.slice(i, i + 2).map((w) => ({ text: String(w?.word ?? "") })).filter((b) => b.text));
  }
  rows.push([{ text: ORAL_QUIZ_EDIT_DONE_BUTTON }]);
  return { keyboard: rows, resize_keyboard: true };
}

export function buildEditActionKeyboard() {
  return { keyboard: [[{ text: ORAL_QUIZ_EDIT_REPLACE_BUTTON }], [{ text: ORAL_QUIZ_EDIT_DELETE_BUTTON }]], resize_keyboard: true };
}

export function buildSlotPickerKeyboard() {
  // Stored order: slot 0 is always the correct pronunciation.
  return { keyboard: [[{ text: "الأولى ✅ الصح" }, { text: "التانية" }, { text: "التالتة" }]], resize_keyboard: true };
}

export function slotFromLabel(text) {
  if (text === "الأولى ✅ الصح") return 0;
  return ORAL_QUIZ_POLL_OPTIONS.indexOf(text);
}

export function editReplacePromptText(word, slot) {
  return `🎙 ابعت النطق الجديد (${slotLabel(slot)}) لكلمة ${word} — هياخد مكان النطق القديم، ويفضل ${slot === 0 ? "هو الصح" : "غلط"} زي ما كان.`;
}

export function editReplacedText(word, slot, lessonLabel) {
  return `✅ اتبدّل النطق ${slotLabel(slot)} لكلمة ${word} في درس «${lessonLabel}».`;
}

export function editDeleteConfirmText(word, lessonLabel) {
  return `🗑 هتحذف كلمة ${word} من اختبار درس «${lessonLabel}»؟ (هيتمسح التلات فويسات بتوعها.)`;
}

export function editDeletedText(word, lessonLabel, remaining) {
  return remaining > 0
    ? `✅ اتحذفت كلمة ${word} من اختبار درس «${lessonLabel}» — بقى فيه ${remaining} كلمة.`
    : `✅ اتحذفت كلمة ${word} — درس «${lessonLabel}» مبقاش فيه اختبار شفوي.`;
}

export function editDoneText(lessonLabel, totalWords) {
  return totalWords > 0
    ? `🏁 خلصت! درس «${lessonLabel}» فيه ${totalWords} كلمة للاختبار الشفوي.`
    : `🏁 خلصت! درس «${lessonLabel}» مبقاش فيه اختبار شفوي.`;
}

// Move one R2 word's 3 variants into the DO (base64 under its audio
// keys) and return the word as source "do". A DO word is returned
// unchanged. Null when any variant cannot be downloaded — the caller
// must not save a half-materialized word.
export async function materializeWordToDo(fetchImpl, storeCall, lessonId, word) {
  if (!word || word.source !== "r2") return word ?? null;
  const id = String(word.wordId || "");
  if (!id) return null;
  const audios = await Promise.all((word.files ?? []).map((file) => fetchVariantAudio(fetchImpl, quizWordUrl(file))));
  if (audios.some((audio) => !audio)) return null;
  const keys = [];
  for (let slot = 0; slot < audios.length; slot += 1) {
    const key = quizAudioKey(lessonId, id, slot);
    await saveQuizAudio(storeCall, key, new Uint8Array(audios[slot]));
    keys.push(key);
  }
  return { word: word.word, wordId: id, files: keys, source: "do" };
}

export { quizAudioKey, quizDataKey };

// Reorder the 3 collected audio keys so the picked correct one is first
// (the quiz engine always treats files[0] as correct).
export function orderAudioKeys(audioKeys, correctPos) {
  const keys = Array.isArray(audioKeys) ? audioKeys.slice(0, 3) : [];
  if (correctPos < 0 || correctPos > 2 || keys.length !== 3) return keys;
  return [keys[correctPos], ...keys.filter((_, i) => i !== correctPos)];
}

// Download a Telegram voice file (getFile via the bot's telegram helper +
// file download, same pattern as the get-code screenshot OCR). Null when
// the file cannot be fetched, is empty, or is absurdly large for a
// pronunciation (> 500 KB).
export async function downloadTelegramVoice(env, fileId, telegramCall) {
  if (!env?.TELEGRAM_BOT_TOKEN || !fileId || typeof telegramCall !== "function") return null;
  try {
    const info = await telegramCall("getFile", { file_id: fileId });
    const filePath = info?.ok ? info.result?.file_path : null;
    if (!filePath) return null;
    const response = await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${filePath}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 500 * 1024) return null;
    return bytes;
  } catch {
    return null;
  }
}

export async function saveQuizAudio(storeCall, key, bytes) {
  if (!storeCall || !key || !bytes?.length) return false;
  await storeCall({ op: "put", key, value: bytesToBase64(bytes) });
  return true;
}

export async function loadQuizAudio(storeCall, key) {
  if (!storeCall || !key) return null;
  try {
    const value = (await storeCall({ op: "get", key })).value ?? null;
    if (typeof value !== "string" || !value) return null;
    const bytes = base64ToBytes(value);
    return bytes?.length ? bytes : null;
  } catch {
    return null;
  }
}

export async function deleteQuizAudio(storeCall, key) {
  if (!storeCall || !key) return;
  try {
    await storeCall({ op: "delete", key });
  } catch {
    // Best effort — an orphaned ~11 KB audio key is harmless.
  }
}

// Append one finished word to a lesson's quiz record (creating it when the
// lesson has none yet). audioKeys must already be ordered correct-first.
// Returns the saved record.
export async function appendQuizWord(storeCall, lessonId, lessonTitle, word, wordId, audioKeys) {
  const data = (await loadQuizData(storeCall, lessonId)) ?? { lessonId, lessonTitle, words: [] };
  if (!Array.isArray(data.words)) data.words = [];
  data.lessonId = lessonId;
  data.lessonTitle = lessonTitle;
  data.words.push({ word: String(word ?? ""), wordId: String(wordId ?? ""), files: (audioKeys ?? []).slice(0, 3) });
  await saveQuizData(storeCall, lessonId, data);
  return data;
}

