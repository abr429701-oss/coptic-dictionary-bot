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
export const ORAL_QUIZ_NO_LESSON_TEXT = "افتح درس «الدرس الاول» في المستوى الأول، وبعدين اضغط «🎙 اختبار الشفوي».";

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

export function quizTotalMarks() {
  return quizWords().length * ORAL_QUIZ_MARKS_PER_WORD;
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

export function newQuizState({ attempt, wordIndex, order, correctPos, pollId = null, pollMessageId = null, awaiting = "poll", marks = [] }) {
  return {
    lessonId: ORAL_QUIZ_LESSON_ID,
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

export function quizFinalText(score, total, marks) {
  const lines = [`🏁 خلصت اختبار الشفوي لدرس «${quizLessonTitle()}»!`, `جبت ${score} من ${total} درجة.`, ""];
  const words = quizWords();
  for (let i = 0; i < words.length; i += 1) {
    const mark = marks?.[i] ?? { poll: 0, record: 0 };
    lines.push(`${words[i].word}: ${(mark.poll ?? 0) + (mark.record ?? 0)}/2`);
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
