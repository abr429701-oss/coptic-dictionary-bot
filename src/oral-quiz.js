import { LEARN_LEVELS } from "./learn-manifest.js";

// Oral quiz (اختبار الشفوي) — admin-only trial, Telegram only (2026-11-29).
//
// SINGLE-VOICE design (user order 2026-11-29, replaces the 3-separate-
// voices design everywhere): the admin records ONE voice per word,
// speaking the numbers himself — "واحد [النطق الأول]، اتنين [النطق
// التاني]، تلاتة [النطق التالت]" — in a single file. The student listens
// and picks ١/٢/٣ in a native Telegram quiz poll (options الأولى/التانية/
// التالتة, correct = correctSlot, NO shuffling — the recording fixes the
// order), then records the word themselves. Each word is worth 2 marks:
// 1 for the poll + 1 for the recording (validated by metadata only,
// 2–60 s, ≥ 1 KB, never kept).
//
// Data model (DO record oral:quizdata:<lessonId>):
//   { lessonId, lessonTitle, words: [{ word, wordId, audio, correctSlot }] }
// where `audio` is the DO key oral:quiz-audio:<lessonId>:<wordId> holding
// the single voice as base64 (~11 KB), and correctSlot is 0|1|2.
// The old 3-file shape ({files:[...], source}) and the bundled L1_03
// JSON (data/oral-quiz.json, 4 words × 3 R2 files) are OBSOLETE: the
// loader below accepts ONLY the new shape, so a lesson has no quiz data
// until the admin re-records its words with the new /addquiz. Old DO
// records, R2 audio and the bundled JSON are left untouched (not deleted)
// — they are simply never served.
//
// Cross-bot state (2026-11-29): progress + completion are shared by
// student CODE so WhatsApp + Messenger resume/block the same way. See
// the oral:shared-progress / oral:shared-done helpers below and the
// GET/POST /quiz-progress + POST /quiz-done endpoints in src/index.js.
// Per-word Shafawy posting: after EACH solved word the running score is
// POSTed to the Shafawy Sheet (see src/shafawy-sheet.js); the Apps
// Script upserts by (code, lesson) and recomputes الدرجة الكلية, so
// repeated posts with increasing scores are safe and the final post is
// idempotent.

export const ORAL_QUIZ_BUTTON = "🎙 اختبار الشفوي";
export const ORAL_QUIZ_LESSON_ID = "m_learn_l1_03";
export const ORAL_QUIZ_MARKS_PER_WORD = 2;
export const ORAL_QUIZ_POLL_OPTIONS = ["الأولى", "التانية", "التالتة"];
export const ORAL_QUIZ_RESULT_PREFIX = "oral:quiz:";
export const ORAL_QUIZ_CANCEL_TEXT = "✅ تم إلغاء اختبار الشفوي.";
export const ORAL_QUIZ_NO_LESSON_TEXT = "افتح درس فيه اختبار شفوي الأول، وبعدين اضغط «🎙 اختبار الشفوي» — أو ضيف اختبار للدرس بـ /addquiz.";
// Oral-lesson helpers — moved here from the deleted src/oral-attendance.js
// (2026-11-29: oral attendance removed, oral quiz kept). They resolve a
// lesson by id, test whether it has a ورقة شفوي ("oral" photo item) and
// give its display title. Used by the quiz button/builder/results and by
// the "🗣 الشفوي" photo item in src/index.js.
export const ORAL_LESSON_HAS_NO_ORAL_TEXT = "الدرس ده مفيهوش ورقة شفوي.";

export function findOralLesson(lessonId, levels = LEARN_LEVELS) {
  const id = String(lessonId ?? "").trim();
  if (!id) return null;
  for (const level of levels ?? []) {
    const lesson = (level?.lessons ?? []).find((l) => l?.id === id);
    if (lesson) return lesson;
  }
  return null;
}

// A lesson has a ورقة شفوي when its manifest items include the "oral" photo.
export function lessonHasOral(lesson) {
  return Array.isArray(lesson?.items) && lesson.items.some((item) => item?.key === "oral");
}

export function oralLessonTitle(lessonId, levels = LEARN_LEVELS) {
  const id = String(lessonId ?? "").trim();
  for (const level of levels ?? []) {
    const lesson = (level?.lessons ?? []).find((l) => l?.id === id);
    if (lesson) return `${level?.title ?? ""} — ${lesson.title}`.replace(/^ — /u, "");
  }
  return id;
}

// Validate a Telegram voice/audio object by metadata only.
// Returns { ok: true } or { ok: false, reason } where reason is one of:
// "missing" (no duration at all), "short" (< 2s), "long" (> 60s),
// "tiny" (file_size present but under 1KB — an empty/broken upload).
export const ORAL_MIN_SECONDS = 2;
export const ORAL_MAX_SECONDS = 60;
// Bytes: a real 2s Opus voice message is several KB; under 1KB is an
// empty/broken upload, not a recording.
export const ORAL_MIN_FILE_SIZE = 1000;

export function validateOralVoice(source) {
  const duration = Number(source?.duration);
  if (!source || !Number.isFinite(duration) || duration <= 0) return { ok: false, reason: "missing" };
  if (duration < ORAL_MIN_SECONDS) return { ok: false, reason: "short" };
  if (duration > ORAL_MAX_SECONDS) return { ok: false, reason: "long" };
  const size = Number(source?.file_size);
  if (Number.isFinite(size) && size < ORAL_MIN_FILE_SIZE) return { ok: false, reason: "tiny" };
  return { ok: true };
}


// DO keys. The lesson record is text-only (word list); each word's single
// voice is its own key so no value approaches the 128 KB per-value limit.
export const ORAL_QUIZ_DATA_PREFIX = "oral:quizdata:";
export function quizDataKey(lessonId) {
  return `${ORAL_QUIZ_DATA_PREFIX}${lessonId}`;
}

export function quizAudioKey(lessonId, wordId) {
  return `oral:quiz-audio:${lessonId}:${wordId}`;
}

// Binary ↔ base64 for DO storage (storeCall is JSON). Voices are ~8 KB,
// so the chunked fromCharCode loop stays far under argument limits.
export function bytesToBase64(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? []);
  let text = "";
  for (let i = 0; i < data.length; i += 0x8000) text += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000));
  return btoa(text);
}

export function base64ToBytes(b64) {
  const text = atob(String(b64 ?? ""));
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

// A valid new-shape word: one DO audio key + a correct slot 0|1|2.
// Anything else (notably the old {files:[...], source} shape) is not a
// quiz word and is dropped by the loader — never served, never synced.
export function isValidQuizWord(word) {
  if (!word || typeof word !== "object") return false;
  if (typeof word.word !== "string" || !word.word.trim()) return false;
  if (typeof word.wordId !== "string" || !word.wordId) return false;
  if (typeof word.audio !== "string" || !word.audio) return false;
  return Number.isInteger(word.correctSlot) && word.correctSlot >= 0 && word.correctSlot <= 2;
}

export function normalizeQuizWord(word, index = 0) {
  if (!word || typeof word !== "object") return null;
  const normalized = {
    word: String(word.word ?? "").trim(),
    wordId: String(word.wordId ?? "") || `w${index}`,
    audio: String(word.audio ?? ""),
    correctSlot: Number.isInteger(word.correctSlot) ? word.correctSlot : -1,
  };
  return isValidQuizWord(normalized) ? normalized : null;
}

// The lesson record the builder writes: { lessonId, lessonTitle, words }.
export async function loadQuizData(storeCall, lessonId) {
  if (!storeCall || !lessonId) return null;
  try {
    const value = (await storeCall({ op: "get", key: quizDataKey(lessonId) })).value ?? null;
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

export async function saveQuizData(storeCall, lessonId, data) {
  if (!storeCall || !lessonId) return null;
  await storeCall({ op: "put", key: quizDataKey(lessonId), value: data });
  return data;
}

// Load a lesson's quiz from the DO record ONLY. No bundled fallback: the
// old 3-file bundle is obsolete, and a lesson with no (valid) DO record
// has no quiz data until the admin re-records it with /addquiz.
export async function loadQuizLesson(storeCall, lessonId) {
  const id = String(lessonId ?? "");
  const data = await loadQuizData(storeCall, id);
  const words = Array.isArray(data?.words) ? data.words.map((w, i) => normalizeQuizWord(w, i)).filter(Boolean) : [];
  return { lessonId: id, lessonTitle: String(data?.lessonTitle ?? id), words };
}

export async function quizHasData(storeCall, lessonId) {
  return (await loadQuizLesson(storeCall, lessonId)).words.length > 0;
}

// The lesson record the editor works on: the DO record, normalized
// (words without a wordId get an index id). Returns null when the lesson
// has no quiz words at all.
export async function materializeQuizRecord(storeCall, lessonId) {
  const lesson = await loadQuizLesson(storeCall, lessonId);
  if (!lesson.words.length) return null;
  return {
    lessonId: lesson.lessonId,
    lessonTitle: lesson.lessonTitle,
    words: lesson.words.map((w) => ({ word: w.word, wordId: w.wordId, audio: w.audio, correctSlot: w.correctSlot })),
  };
}

export const ORAL_QUIZ_LIST_LIMIT = 100;

export async function listQuizResults(storeCall) {
  if (!storeCall) return [];
  try {
    const res = await storeCall({ op: "listprefix", key: ORAL_QUIZ_RESULT_PREFIX, limit: ORAL_QUIZ_LIST_LIMIT });
    return Array.isArray(res?.entries) ? res.entries : [];
  } catch {
    return [];
  }
}

// Shared quiz data for the other bots (2026-11-29, user order): WhatsApp
// and Messenger read the SAME lesson data Telegram serves — including
// /addquiz builder words (DO) and /editquiz edits — through GET
// /quiz-data, authenticated with the registry secret. Audio is inlined
// as base64 (one file per word), so the caller needs no other access.
// Only lessons with valid new-shape DO words list; the obsolete bundle
// never appears.
export async function listQuizLessons(storeCall) {
  const ids = new Set();
  try {
    const res = await storeCall({ op: "listprefix", key: ORAL_QUIZ_DATA_PREFIX, limit: 100 });
    for (const e of (res?.entries ?? [])) {
      const id = String(e?.key ?? "").slice(ORAL_QUIZ_DATA_PREFIX.length);
      if (id) ids.add(id);
    }
  } catch { /* no lessons list */ }
  const lessons = [];
  for (const id of ids) {
    const lesson = await loadQuizLesson(storeCall, id).catch(() => null);
    if (lesson?.words?.length) lessons.push({ lessonId: id, lessonTitle: lesson.lessonTitle, wordCount: lesson.words.length });
  }
  return lessons;
}

export async function quizLessonForSync(storeCall, lessonId) {
  const lesson = await loadQuizLesson(storeCall, lessonId);
  if (!lesson?.words?.length) return null;
  const words = [];
  for (const entry of lesson.words) {
    const audio = await fetchQuizAudio(storeCall, entry);
    words.push({ word: entry.word, wordId: entry.wordId, audio: audio ? bytesToBase64(new Uint8Array(audio)) : null, correctSlot: entry.correctSlot });
  }
  return { lessonId: lesson.lessonId, lessonTitle: lesson.lessonTitle, words };
}

export function quizAlreadyDoneText(lessonTitle, score, total) {
  return `✅ انت خلصت اختبار الشفوي لدرس «${lessonTitle}» قبل كده — جبت ${score} من ${total} درجة.\nالاختبار الشفوي لكل درس بيتعمل مرة واحدة بس.`;
}

export function quizResumeText(lessonTitle, wordIndex) {
  return `▶️ هنكمل اختبار الشفوي لدرس «${lessonTitle}» من الكلمة رقم ${wordIndex + 1}.`;
}

// One attempt per lesson (2026-11-29): true when the student already
// has a COMPLETED result for the lesson. An abandoned attempt (state
// but no saved result) does not count.
export async function quizLessonCompleted(storeCall, userId, lessonId) {
  const done = (await getOralQuizResult(storeCall, userId))?.lessons?.[String(lessonId)];
  return done ? { score: done.score ?? 0, total: done.total ?? 0 } : null;
}

// Admin list of saved grades: entries are {key, value} from
// listQuizResults; titleOf maps a lesson id to its display title.
export function formatQuizResults(entries, titleOf) {
  const rows = (entries ?? [])
    .map(({ key, value }) => ({ userId: String(key ?? "").slice(ORAL_QUIZ_RESULT_PREFIX.length), name: value?.name ?? "", lessons: value?.lessons ?? {} }))
    .filter((row) => Object.keys(row.lessons).length)
    .sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "ar"));
  if (!rows.length) return "🎙 لسه مفيش حد خلّص اختبار شفوي.";
  const totalMarks = rows.reduce((sum, row) => sum + Object.values(row.lessons).reduce((s, l) => s + (l?.score ?? 0), 0), 0);
  const lines = [`🎙 درجات الاختبار الشفوي — ${rows.length} طالب، مجموع الدرجات ${totalMarks}`, ""];
  let shown = 0;
  for (const row of rows) {
    const who = row.name ? `${row.name} (🆔 ${row.userId})` : `🆔 ${row.userId}`;
    const parts = Object.entries(row.lessons).map(([lessonId, lesson]) => `«${titleOf(lessonId)}»: ${lesson?.score ?? 0}/${lesson?.total ?? 0}`);
    const line = `• ${who} — ${parts.join("، ")}`;
    if ([...lines, line].join("\n").length > 3800) break;
    lines.push(line);
    shown += 1;
  }
  if (shown < rows.length) lines.push(`…و ${rows.length - shown} طالب آخرين (القائمة طويلة).`);
  return lines.join("\n");
}

export function quizTotalMarks(words = []) {
  return (Array.isArray(words) ? words.length : 0) * ORAL_QUIZ_MARKS_PER_WORD;
}

export function quizScore(marks = []) {
  return (Array.isArray(marks) ? marks : []).reduce((sum, m) => sum + (m?.poll ?? 0) + (m?.record ?? 0), 0);
}

// The in-progress quiz state on the user record. correctSlot is the
// recording's fixed correct number (0|1|2) — no shuffling: the single
// voice fixes the order. Older states stored correctPos instead; readers
// treat correctSlot ?? correctPos as the slot.
export function newQuizState({ lessonId = ORAL_QUIZ_LESSON_ID, attempt, wordIndex, correctSlot, pollId = null, pollMessageId = null, awaiting = "poll", marks = [] }) {
  return {
    lessonId,
    attempt,
    wordIndex,
    correctSlot,
    pollId,
    pollMessageId,
    awaiting,
    marks,
  };
}

export function buildQuizPollPayload(chatId, word, correctSlot) {
  return {
    chat_id: chatId,
    question: `أنهي نطق صح لكلمة ${word}؟`,
    options: ORAL_QUIZ_POLL_OPTIONS.map((text) => ({ text })),
    type: "quiz",
    correct_option_id: correctSlot,
    explanation: `النطق الصح هو رقم ${correctSlot + 1} — ${word}`,
    is_anonymous: false,
  };
}

export function quizRecordPromptText(word) {
  return `🎙 دلوقتي انطق كلمة ${word} وسجّلها هنا.\n(للإلغاء: /cancel)`;
}

export function quizPollFeedbackText(word, chosenPos, correctSlot) {
  const line = chosenPos === correctSlot
    ? `✅ صح! النطق رقم ${correctSlot + 1} هو الصح — خدت درجة الاستبيان.`
    : `❌ غلط — النطق الصح هو رقم ${correctSlot + 1}.`;
  return `${line}\n\n${quizRecordPromptText(word)}`;
}

export function quizRejectedText(word, reason) {
  if (reason === "short") return `⚠️ التسجيل قصير جدًا — انطق كلمة ${word} وسجّل تاني.`;
  if (reason === "long") return `⚠️ التسجيل طويل جدًا — انطق كلمة ${word} مرة واحدة بس وسجّل تاني.`;
  return `⚠️ التسجيل مش واضح — انطق كلمة ${word} وسجّل تاني.`;
}

export function quizFinalText(score, total, marks, words = [], lessonTitle = "") {
  const lines = [`🏁 خلصت اختبار الشفوي لدرس «${lessonTitle}»!`, `جبت ${score} من ${total} درجة.`, ""];
  const list = Array.isArray(words) ? words : [];
  for (let i = 0; i < list.length; i += 1) {
    const mark = marks?.[i] ?? { poll: 0, record: 0 };
    lines.push(`${list[i].word}: ${(mark.poll ?? 0) + (mark.record ?? 0)}/2`);
  }
  return lines.join("\n");
}

export function quizResultKey(userId) {
  return `${ORAL_QUIZ_RESULT_PREFIX}${userId}`;
}

export async function getOralQuizResult(storeCall, userId) {
  if (!storeCall) return null;
  try {
    const value = (await storeCall({ op: "get", key: quizResultKey(userId) })).value ?? null;
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

// A retake overwrites the lesson entry (attempts counts every finished run).
export async function saveOralQuizResult(storeCall, userId, name, lessonId, score, total, marks) {
  const key = quizResultKey(userId);
  const record = (await getOralQuizResult(storeCall, userId)) ?? { userId: String(userId), name: String(name ?? ""), lessons: {} };
  if (!record.lessons || typeof record.lessons !== "object") record.lessons = {};
  const previous = record.lessons[lessonId];
  record.lessons[lessonId] = {
    score,
    total,
    marks,
    attempts: (previous?.attempts ?? 0) + 1,
    at: new Date().toISOString(),
  };
  if (name) record.name = String(name);
  await storeCall({ op: "put", key, value: record });
  return record;
}

// Fetch one word's single voice from the DO (base64 under its audio
// key). Null on any failure — a word with a missing voice cannot be
// quizzed, so the caller aborts that word.
export async function fetchQuizAudio(storeCall, entry) {
  const key = entry?.audio;
  if (!key || !storeCall) return null;
  try {
    const value = (await storeCall({ op: "get", key })).value ?? null;
    if (typeof value !== "string" || !value) return null;
    const bytes = base64ToBytes(value);
    return bytes?.length ? bytes.buffer : null;
  } catch {
    return null;
  }
}

// ---- Shared cross-bot quiz state (2026-11-29) ---------------------------
// Keyed by the student's CODE (not by platform user id), so a quiz
// started on one bot resumes/blocks on every bot. Stored in the
// UserStore DO, the same store the get-code registry lives in.
//   oral:shared-progress:<code>:<lessonId> → { lessonId, wordIndex, marks, score, total, updatedAt }
//     wordIndex = the NEXT word to solve (words before it are done).
//   oral:shared-done:<code>:<lessonId> → { lessonId, score, total, at }
// A student with no code has no shared state (per-platform only).
export const ORAL_QUIZ_SHARED_PROGRESS_PREFIX = "oral:shared-progress:";
export const ORAL_QUIZ_SHARED_DONE_PREFIX = "oral:shared-done:";

export function isValidQuizCode(code) {
  return /^\d{6,10}$/u.test(String(code ?? "").trim());
}

export function sharedQuizProgressKey(code, lessonId) {
  return `${ORAL_QUIZ_SHARED_PROGRESS_PREFIX}${String(code ?? "").trim()}:${String(lessonId ?? "")}`;
}

export function sharedQuizDoneKey(code, lessonId) {
  return `${ORAL_QUIZ_SHARED_DONE_PREFIX}${String(code ?? "").trim()}:${String(lessonId ?? "")}`;
}

function normalizeSharedMarks(marks) {
  if (!Array.isArray(marks)) return [];
  return marks.map((m) => ({ poll: m?.poll === 1 ? 1 : 0, record: m?.record === 1 ? 1 : 0 }));
}

// Read both halves at once: { done, progress }, each null when absent.
export async function getSharedQuizState(storeCall, code, lessonId) {
  const empty = { done: null, progress: null };
  if (!storeCall || !isValidQuizCode(code) || !lessonId) return empty;
  try {
    const [doneValue, progressValue] = await Promise.all([
      storeCall({ op: "get", key: sharedQuizDoneKey(code, lessonId) }),
      storeCall({ op: "get", key: sharedQuizProgressKey(code, lessonId) }),
    ]);
    const doneRaw = doneValue?.value ?? null;
    const progressRaw = progressValue?.value ?? null;
    const done = doneRaw && typeof doneRaw === "object" && Number.isFinite(Number(doneRaw.score))
      ? { lessonId: String(lessonId), score: Number(doneRaw.score), total: Number(doneRaw.total), at: String(doneRaw.at ?? "") }
      : null;
    const progress = progressRaw && typeof progressRaw === "object" && Number.isInteger(progressRaw.wordIndex) && progressRaw.wordIndex >= 0
      ? { lessonId: String(lessonId), wordIndex: progressRaw.wordIndex, marks: normalizeSharedMarks(progressRaw.marks), score: Number(progressRaw.score ?? quizScore(progressRaw.marks)), total: Number(progressRaw.total ?? 0), updatedAt: String(progressRaw.updatedAt ?? "") }
      : null;
    return { done, progress };
  } catch {
    return empty;
  }
}

// Save progress after a word is solved (poll + recording both done).
// Returns the saved progress, or null when the code/lesson is invalid.
export async function saveSharedQuizProgress(storeCall, code, lessonId, { wordIndex, marks, score, total }) {
  if (!storeCall || !isValidQuizCode(code) || !lessonId || !Number.isInteger(wordIndex) || wordIndex < 0) return null;
  const progress = {
    lessonId: String(lessonId),
    wordIndex,
    marks: normalizeSharedMarks(marks),
    score: Number(score ?? quizScore(marks)),
    total: Number(total ?? 0),
    updatedAt: new Date().toISOString(),
  };
  try {
    await storeCall({ op: "put", key: sharedQuizProgressKey(code, lessonId), value: progress });
    return progress;
  } catch {
    return null;
  }
}

// Mark a lesson completed for the code (at quiz end) and clear any
// in-progress record, so a later start blocks instead of resuming.
// Returns the saved done record, or null when the code/lesson is invalid.
export async function saveSharedQuizDone(storeCall, code, lessonId, { score, total }) {
  if (!storeCall || !isValidQuizCode(code) || !lessonId) return null;
  const done = { lessonId: String(lessonId), score: Number(score ?? 0), total: Number(total ?? 0), at: new Date().toISOString() };
  try {
    await storeCall({ op: "put", key: sharedQuizDoneKey(code, lessonId), value: done });
    try { await storeCall({ op: "delete", key: sharedQuizProgressKey(code, lessonId) }); } catch { /* progress may not exist */ }
    return done;
  } catch {
    return null;
  }
}
