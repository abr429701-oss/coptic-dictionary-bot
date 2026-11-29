// Oral-quiz builder (/addquiz) + editor (/editquiz) — admin-only, Telegram only (2026-11-29).
//
// SINGLE-VOICE design (user order 2026-11-29): the admin builds an oral
// quiz himself, from the bot, for any lesson with a ورقة شفوي — no more
// sending voices to the assistant per lesson:
//   /addquiz → pick a lesson → send the Coptic word → send ONE voice
//   ("واحد [النطق الأول]، اتنين [النطق التاني]، تلاتة [النطق التالت]" in
//   a single file) → tap which number is correct → "➕ كلمة تانية" or
//   "✅ خلصت".
//
// Storage: the Worker has NO R2 write binding (lesson media is uploaded
// to R2 from the VM, never from the Worker), so builder audio lives in
// the UserStore DO as base64 — one key per word (see quizAudioKey in
// src/oral-quiz.js), ~11 KB, far under the 128 KB per-value limit.
// The lesson record (word list, text only) is the DO key from
// quizDataKey(); each word is { word, wordId, audio, correctSlot }.
// The quiz engine (src/oral-quiz.js loadQuizLesson) reads the DO record;
// there is no bundled fallback — the old 3-file shape is obsolete and
// the loader drops old-shape words.
//
// Builder state lives on the user record as `oralQuizBuild`:
//   { step, lessonId, word, wordId, audioKey }
// Steps: "lesson" → "word" → "voice" → "correct" → "more" (loop back to
// "word", or finish). /cancel clears it and deletes the audio key saved
// so far for the unfinished word.

import { LEARN_LEVELS } from "./learn-manifest.js";
import { lessonHasOral, oralLessonTitle } from "./oral-attendance.js";
import { ORAL_QUIZ_POLL_OPTIONS, quizAudioKey, quizDataKey, bytesToBase64, base64ToBytes, loadQuizData, saveQuizData } from "./oral-quiz.js";

export const ORAL_QUIZ_BUILD_MORE_BUTTON = "➕ كلمة تانية";
export const ORAL_QUIZ_BUILD_DONE_BUTTON = "✅ خلصت";
export const ORAL_QUIZ_BUILD_CANCEL_TEXT = "✅ تم إلغاء إضافة اختبار الشفوي.";
export const ORAL_QUIZ_BUILD_STEPS = ["lesson", "word", "voice", "correct", "more"];
export const ORAL_QUIZ_BUILD_VOICE_STEPS = ["voice"];

export function newBuildState() {
  return { step: "lesson", lessonId: null, word: null, wordId: null, audioKey: null };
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

export function buildVoicePromptText(word) {
  return `🎙 ابعت فويس واحد لكلمة ${word} — قول فيه «واحد [النطق الأول]، اتنين [النطق التاني]، تلاتة [النطق التالت]» ورا بعض في نفس الفويس.`;
}

export function buildCorrectPromptText(word) {
  return `أنهي رقم هو النطق الصح لكلمة ${word}؟`;
}

export function buildVoiceRejectedText(word, reason) {
  if (reason === "short") return `⚠️ التسجيل قصير جدًا — ابعت الفويس تاني لكلمة ${word}.`;
  if (reason === "long") return `⚠️ التسجيل طويل جدًا — ابعت الفويس مرة واحدة بس لكلمة ${word}.`;
  return `⚠️ التسجيل مش واضح — ابعت الفويس تاني لكلمة ${word}.`;
}

export function buildSavedText(word, lessonLabel, totalWords) {
  return `✅ اتحفظت كلمة ${word} في درس «${lessonLabel}» — بقى فيه ${totalWords} كلمة للاختبار.`;
}

export function buildDoneText(lessonLabel, totalWords) {
  return `🏁 خلصت! درس «${lessonLabel}» فيه ${totalWords} كلمة للاختبار الشفوي — جرّبه من زرار «🎙 اختبار الشفوي» في الدرس أو بـ /oralquiz.`;
}

// ---- Quiz editor (/editquiz) ---------------------------------------------
// The admin replaces a word's single voice, changes which number is
// correct, or deletes the whole word (word + its DO audio key). There
// are no slots anymore: one voice per word, one correct number.

export const ORAL_QUIZ_EDIT_REPLACE_BUTTON = "🔁 بدّل الفويس";
export const ORAL_QUIZ_EDIT_CHANGE_CORRECT_BUTTON = "🔢 غيّر رقم الصح";
export const ORAL_QUIZ_EDIT_DELETE_BUTTON = "🗑 احذف الكلمة";
export const ORAL_QUIZ_EDIT_DONE_BUTTON = "✅ خلصت";
export const ORAL_QUIZ_EDIT_CONFIRM_DELETE_BUTTON = "✅ احذفها";
export const ORAL_QUIZ_EDIT_KEEP_BUTTON = "❌ إلغاء";
export const ORAL_QUIZ_EDIT_CANCEL_TEXT = "✅ تم إلغاء تعديل اختبار الشفوي.";

export function newEditState() {
  return { step: "lesson", lessonId: null, lessonTitle: null, wordId: null, word: null, correctSlot: null };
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
  return { keyboard: [[{ text: ORAL_QUIZ_EDIT_REPLACE_BUTTON }], [{ text: ORAL_QUIZ_EDIT_CHANGE_CORRECT_BUTTON }], [{ text: ORAL_QUIZ_EDIT_DELETE_BUTTON }]], resize_keyboard: true };
}

export function editReplacePromptText(word) {
  return `🎙 ابعت الفويس الجديد لكلمة ${word} — فويس واحد فيه التلات نطقات: «واحد …، اتنين …، تلاتة …».`;
}

export function editReplacedText(word, lessonLabel) {
  return `✅ اتبدّل فويس كلمة ${word} في درس «${lessonLabel}».`;
}

export function editCorrectPromptText(word) {
  return `أنهي رقم هو النطق الصح لكلمة ${word}؟`;
}

export function editCorrectChangedText(word, correctSlot, lessonLabel) {
  return `✅ بقى النطق الصح لكلمة ${word} هو رقم ${correctSlot + 1} في درس «${lessonLabel}».`;
}

export function editDeleteConfirmText(word, lessonLabel) {
  return `🗑 هتحذف كلمة ${word} من اختبار درس «${lessonLabel}»؟ (هيتمسح الفويس بتاعها.)`;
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

export { quizAudioKey, quizDataKey };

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

// Append one finished word to a lesson's quiz record (creating it when
// the lesson has none yet). Returns the saved record.
export async function appendQuizWord(storeCall, lessonId, lessonTitle, word, wordId, audioKey, correctSlot) {
  const data = (await loadQuizData(storeCall, lessonId)) ?? { lessonId, lessonTitle, words: [] };
  if (!Array.isArray(data.words)) data.words = [];
  data.lessonId = lessonId;
  data.lessonTitle = lessonTitle;
  data.words.push({ word: String(word ?? ""), wordId: String(wordId ?? ""), audio: String(audioKey ?? ""), correctSlot: Number(correctSlot) });
  await saveQuizData(storeCall, lessonId, data);
  return data;
}
