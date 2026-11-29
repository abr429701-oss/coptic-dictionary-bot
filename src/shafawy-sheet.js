// Shafawy grades → Google Sheet (Apps Script web app, 2026-11-29).
//
// The bot POSTs one row per finished oral quiz: {name, code, lesson,
// score, total, date, platform}. The write is fire-and-forget — a Sheet
// failure must never block the student's result message — so
// postShafawyGrade never throws and the caller runs it inBackground.
// The Apps Script (~/workspace/shafawy-sheet/Code.gs, NOT in git — it
// carries the shared secret) upserts by (code, lesson): one row per
// student per lesson; a blank code always appends.
export function cairoDateTime(date = new Date()) {
  const at = date instanceof Date ? date : new Date(date ?? Date.now());
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(at);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

export function buildShafawyGrade({ name, code, lessonTitle, score, total, at, platform }) {
  return {
    name: String(name ?? "").trim(),
    code: String(code ?? "").trim(),
    lesson: String(lessonTitle ?? "").trim(),
    score: Number(score),
    total: Number(total),
    date: cairoDateTime(at),
    platform: String(platform ?? "تلجرام").trim(),
  };
}

export async function postShafawyGrade(url, secret, grade, fetchImpl = fetch) {
  if (!url || !secret) return { ok: false, error: "shafawy-unconfigured" };
  try {
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...grade, secret }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data || data.ok !== true) return { ok: false, error: "shafawy-unreadable" };
    return { ok: true, row: data.row ?? null, updated: data.updated ?? false };
  } catch {
    return { ok: false, error: "shafawy-unreachable" };
  }
}
