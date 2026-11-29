// Oral quiz (اختبار الشفوي) — admin-only trial, Telegram only (2026-11-29).
//
// The admin records 3 pronunciations of each word of a lesson's ورقة شفوي
// (1 correct + 2 wrong, same voice, first file of each triple is the
// correct one) and the bot quizzes the student on them, one word at a time:
//   1. The bot sends the 3 pronunciations as THREE separate voice messages,
//      each captioned with its number (١ / ٢ / ٣, in shuffled order), so
//      the student hears each one and knows which slot it is — the number
//      is visible text under the voice, not hidden inside one audio file.
//   2. A native Telegram quiz poll follows immediately ("أنهي نطق صح لكلمة
//      X؟", options الأولى/التانية/التالتة). Poll options are text-only, so
//      the voices cannot live inside the poll itself; the poll's correct
//      answer is the shuffled position of the correct recording, and
//      Telegram itself marks the student's pick صح/غلط.
//   3. The student then records the word themselves. The recording is
//      validated by metadata only (same rule as oral attendance: 2–60 s,
//      ≥ 1 KB) and is never kept — no similarity comparison in this trial.
// Each word is worth 2 marks: 1 for the poll + 1 for the recording.
// Trial scope: lesson m_learn_l1_03 (الدرس الاول) only, 4 words, 8 marks.
// The admin's recordings live in the public R2 bucket coptic-lessons under
// oral-quiz/l1-03/; the mapping word → files is data/oral-quiz.json.
//
// Self-service (2026-11-29, /addquiz — see src/oral-quiz-builder.js):
// the admin adds quizzes himself from the bot, for any lesson with a ورقة
// شفوي. Those words live in the UserStore DO, not in the bundled JSON —
// the Worker has NO R2 write binding, so builder audio is stored in the
// DO as base64 (one key per variant, ~11 KB each, well under the 128 KB
// per-value limit). loadQuizLesson() reads the DO record first and falls
// back to the bundled JSON (L1_03 only) when a lesson has no DO record.

import quizData from "../data/oral-quiz.json" with { type: "json" };

export const ORAL_QUIZ_BUTTON = "🎙 اختبار الشفوي";
export const ORAL_QUIZ_LESSON_ID = "m_learn_l1_03";
export const ORAL_QUIZ_R2_BASE = "https://pub-e39b5be260724e0ea1bbf6a7db089987.r2.dev/oral-quiz/l1-03";
export const ORAL_QUIZ_MARKS_PER_WORD = 2;
export const ORAL_QUIZ_POLL_OPTIONS = ["الأولى", "التانية", "التالتة"];
// Caption of each of the 3 voice messages, by slot (shuffled) position.
export const ORAL_QUIZ_SLOT_CAPTIONS = ["١", "٢", "٣"];
export const ORAL_QUIZ_RESULT_PREFIX = "oral:quiz:";
export const ORAL_QUIZ_CANCEL_TEXT = "✅ تم إلغاء اختبار الشفوي.";
export const ORAL_QUIZ_NO_LESSON_TEXT = "افتح درس فيه اختبار شفوي الأول، وبعدين اضغط «🎙 اختبار الشفوي» — أو ضيف اختبار للدرس بـ /addquiz.";

// DO keys. The lesson record is text-only (word list); each variant's
// audio is its own key so no value approaches the 128 KB per-value limit.
export const ORAL_QUIZ_DATA_PREFIX = "oral:quizdata:";
export function quizDataKey(lessonId) {
  return `${ORAL_QUIZ_DATA_PREFIX}${lessonId}`;
}

export function quizAudioKey(lessonId, wordId, slot) {
  return `oral:quiz-audio:${lessonId}:${wordId}:${slot}`;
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

// The lesson record the builder writes: { lessonId, lessonTitle, words }.
// words[i].files are DO audio keys, files[0] always the correct one.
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

// Load a lesson's quiz: the DO record first (builder-added words, audio in
// the DO), else the bundled JSON for the trial lesson (audio on R2), else
// an empty word list. Every word carries `source` so the audio fetcher
// knows where its variants live.
export async function loadQuizLesson(storeCall, lessonId) {
  const id = String(lessonId ?? "");
  const data = await loadQuizData(storeCall, id);
  if (data && Array.isArray(data.words) && data.words.length) {
    return {
      lessonId: id,
      lessonTitle: String(data.lessonTitle ?? id),
      // A word's source is stored per word: builder words are "do"
      // (audio keys in the DO); materialized bundled words keep "r2"
      // (filenames on R2) until one of their voices is replaced.
      words: data.words.map((w) => ({ word: String(w?.word ?? ""), wordId: String(w?.wordId ?? ""), files: Array.isArray(w?.files) ? w.files.slice(0, 3) : [], source: w?.source === "r2" ? "r2" : "do" })),
    };
  }
  if (id === ORAL_QUIZ_LESSON_ID) {
    return {
      lessonId: id,
      lessonTitle: quizLessonTitle(),
      words: quizWords().map((w) => ({ word: w.word, wordId: "", files: Array.isArray(w?.files) ? w.files.slice(0, 3) : [], source: "r2" })),
    };
  }
  return { lessonId: id, lessonTitle: id, words: [] };
}

export async function quizHasData(storeCall, lessonId) {
  return (await loadQuizLesson(storeCall, lessonId)).words.length > 0;
}

// The lesson record the editor works on: the DO record when one exists,
// else a record built from the loaded lesson (bundled words keep source
// "r2" + R2 filenames). Every word gets a wordId (bundled words have
// none). The caller saves it with saveQuizData() after editing. Returns
// null when the lesson has no quiz words at all.
export async function materializeQuizRecord(storeCall, lessonId) {
  const lesson = await loadQuizLesson(storeCall, lessonId);
  if (!lesson.words.length) return null;
  return {
    lessonId: lesson.lessonId,
    lessonTitle: lesson.lessonTitle,
    // Bundled words have no wordId — assign index ids (w0, w1, …).
    // Index ids are deterministic across calls, so an edit state holding
    // one still matches the record the voice/delete step loads later;
    // builder wordIds are timestamp-based and can never collide with
    // them. Once saved, the record's wordIds persist as stored.
    words: lesson.words.map((w, i) => ({
      word: w.word,
      wordId: w.wordId || `w${i}`,
      files: [...w.files],
      source: w.source,
    })),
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
// as base64 (DO words) or fetched from R2 and inlined (bundled words),
// so the caller needs no other access. The bundled trial lesson lists
// even with no DO record (loadQuizLesson falls back to it).
export async function listQuizLessons(storeCall) {
  const ids = new Set([ORAL_QUIZ_LESSON_ID]);
  try {
    const res = await storeCall({ op: "listprefix", key: ORAL_QUIZ_DATA_PREFIX, limit: 100 });
    for (const e of (res?.entries ?? [])) {
      const id = String(e?.key ?? "").slice(ORAL_QUIZ_DATA_PREFIX.length);
      if (id) ids.add(id);
    }
  } catch { /* the bundled lesson still lists */ }
  const lessons = [];
  for (const id of ids) {
    const lesson = await loadQuizLesson(storeCall, id).catch(() => null);
    if (lesson?.words?.length) lessons.push({ lessonId: id, lessonTitle: lesson.lessonTitle, wordCount: lesson.words.length });
  }
  return lessons;
}

export async function quizLessonForSync(fetchImpl, storeCall, lessonId) {
  const lesson = await loadQuizLesson(storeCall, lessonId);
  if (!lesson?.words?.length) return null;
  const words = [];
  for (const entry of lesson.words) {
    const files = [];
    for (let slot = 0; slot < 3; slot++) {
      const buf = await fetchQuizVariantAudio(fetchImpl, storeCall, entry, slot);
      files.push(buf ? bytesToBase64(new Uint8Array(buf)) : null);
    }
    words.push({ word: entry.word, wordId: entry.wordId, files });
  }
  return { lessonId: lesson.lessonId, lessonTitle: lesson.lessonTitle, words };
}

export function quizAlreadyDoneText(lessonTitle, score, total) {
  return `✅ انت خلصت اختبار الشفوي لدرس «${lessonTitle}» قبل كده — جبت ${score} من ${total} درجة.\nالاختبار الشفوي لكل درس بيتعمل مرة واحدة بس.`;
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

// Variant 0 is always the correct pronunciation; 1 and 2 are the wrong ones.
export function quizWords() {
  return Array.isArray(quizData?.words) ? quizData.words : [];
}

export function quizLessonTitle() {
  return String(quizData?.lessonTitle ?? "الدرس الاول");
}

export function quizWordUrl(file) {
  return `${ORAL_QUIZ_R2_BASE}/${String(file ?? "").replace(/^\/+/u, "")}`;
}

export function quizTotalMarks(words = quizWords()) {
  return (Array.isArray(words) ? words.length : 0) * ORAL_QUIZ_MARKS_PER_WORD;
}

// Shuffle the 3 variant indices so the correct recording lands in a random
// slot each attempt (students must listen, not memorize a position).
// Returns { order, correctPos }: order[position] is the variant index played
// at that position; correctPos is the position holding variant 0.
export function shuffleQuizOrder(random = Math.random) {
  const order = [0, 1, 2];
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { order, correctPos: order.indexOf(0) };
}

export function newQuizState({ lessonId = ORAL_QUIZ_LESSON_ID, attempt, wordIndex, order, correctPos, pollId = null, pollMessageId = null, awaiting = "poll", marks = [] }) {
  return {
    lessonId,
    attempt,
    wordIndex,
    order,
    correctPos,
    pollId,
    pollMessageId,
    awaiting,
    marks,
  };
}

export function buildQuizPollPayload(chatId, word, correctPos) {
  return {
    chat_id: chatId,
    question: `أنهي نطق صح لكلمة ${word}؟`,
    options: ORAL_QUIZ_POLL_OPTIONS.map((text) => ({ text })),
    type: "quiz",
    correct_option_id: correctPos,
    explanation: `النطق الصح هو رقم ${correctPos + 1} — ${word}`,
    is_anonymous: false,
  };
}

export function quizRecordPromptText(word) {
  return `🎙 دلوقتي انطق كلمة ${word} وسجّلها هنا.\n(للإلغاء: /cancel)`;
}

export function quizPollFeedbackText(word, chosenPos, correctPos) {
  const line = chosenPos === correctPos
    ? `✅ صح! النطق رقم ${correctPos + 1} هو الصح — خدت درجة الاستبيان.`
    : `❌ غلط — النطق الصح هو رقم ${correctPos + 1}.`;
  return `${line}\n\n${quizRecordPromptText(word)}`;
}

export function quizRejectedText(word, reason) {
  if (reason === "short") return `⚠️ التسجيل قصير جدًا — انطق كلمة ${word} وسجّل تاني.`;
  if (reason === "long") return `⚠️ التسجيل طويل جدًا — انطق كلمة ${word} مرة واحدة بس وسجّل تاني.`;
  return `⚠️ التسجيل مش واضح — انطق كلمة ${word} وسجّل تاني.`;
}

export function quizFinalText(score, total, marks, words = quizWords(), lessonTitle = quizLessonTitle()) {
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

// Fetch one variant file (R2). Null on any failure — a word with a missing
// variant cannot be quizzed fairly, so the caller aborts that word.
export async function fetchVariantAudio(fetchImpl, url) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(9000) });
    if (!res?.ok) return null;
    const buf = await res.arrayBuffer();
    return buf?.byteLength ? buf : null;
  } catch {
    return null;
  }
}

// Fetch one variant of a loaded word, from wherever it lives: the DO
// (builder-added words — files[i] is a DO audio key holding base64) or R2
// (bundled trial words — files[i] is a filename). Null on any failure.
export async function fetchQuizVariantAudio(fetchImpl, storeCall, entry, variantIndex) {
  const file = entry?.files?.[variantIndex];
  if (!file) return null;
  if (entry?.source === "do") {
    try {
      const value = (await storeCall({ op: "get", key: file })).value ?? null;
      if (typeof value !== "string" || !value) return null;
      const bytes = base64ToBytes(value);
      return bytes?.length ? bytes.buffer : null;
    } catch {
      return null;
    }
  }
  return fetchVariantAudio(fetchImpl, quizWordUrl(file));
}
