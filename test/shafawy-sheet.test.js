import test from "node:test";
import assert from "node:assert/strict";
import { cairoDateTime, buildShafawyGrade, postShafawyGrade } from "../src/shafawy-sheet.js";

test("shafawy: Cairo date is YYYY-MM-DD HH:mm in Africa/Cairo", () => {
  // 2026-11-29T04:00:00Z is 06:00 in Cairo (EET, UTC+2 in November).
  assert.equal(cairoDateTime(new Date("2026-11-29T04:00:00.000Z")), "2026-11-29 06:00");
  assert.match(cairoDateTime(new Date()), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

test("shafawy: grade row carries the Sheet columns, trimmed, platform defaults to تلجرام", () => {
  const row = buildShafawyGrade({
    name: "  اختبار شفوي ",
    code: "85967151",
    lessonTitle: "الدرس الاول",
    score: 7,
    total: 8,
    at: new Date("2026-11-29T04:00:00.000Z"),
  });
  assert.deepEqual(row, {
    name: "اختبار شفوي",
    code: "85967151",
    lesson: "الدرس الاول",
    score: 7,
    total: 8,
    date: "2026-11-29 06:00",
    platform: "تلجرام",
  });
  // The quiz's lessonTitle carries a level prefix ("المستوى الأول — الدرس
  // الاول"); the Sheet columns are the short titles, so the prefix is
  // stripped — a prefixed title that kept the prefix matched no column
  // and the grade never landed (live bug 29 Nov ~06:28).
  assert.equal(
    buildShafawyGrade({ name: "N", code: "1", lessonTitle: "المستوى الأول — الدرس الاول", score: 2, total: 2 }).lesson,
    "الدرس الاول",
  );
  assert.equal(
    buildShafawyGrade({ name: "N", code: "1", lessonTitle: "المستوى الثاني — الدرس الثالث", score: 2, total: 2 }).lesson,
    "الدرس الثالث",
  );
  // A student with no code yet still gets a row (blank code — the script
  // appends instead of upserting).
  assert.equal(buildShafawyGrade({ name: "X", code: "", lessonTitle: "L", score: 1, total: 2 }).code, "");
});

test("shafawy: POST sends the grade + secret as JSON; never throws", async () => {
  const seen = [];
  const stub = async (url, options) => {
    seen.push({ url, body: JSON.parse(options.body) });
    return Response.json({ ok: true, row: 5, updated: false });
  };
  const grade = buildShafawyGrade({ name: "N", code: "1", lessonTitle: "L", score: 3, total: 4 });
  const res = await postShafawyGrade("https://script.example/exec", "s3cr3t", grade, stub);
  assert.deepEqual(res, { ok: true, row: 5, updated: false });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://script.example/exec");
  assert.equal(seen[0].body.secret, "s3cr3t");
  assert.equal(seen[0].body.lesson, "L");
  assert.equal(seen[0].body.score, 3);

  // No URL or no secret: nothing is sent.
  assert.deepEqual(await postShafawyGrade("", "s3cr3t", grade, stub), { ok: false, error: "shafawy-unconfigured" });
  assert.deepEqual(await postShafawyGrade("https://script.example/exec", "", grade, stub), { ok: false, error: "shafawy-unconfigured" });
  assert.equal(seen.length, 1);

  // A doGet-shaped reply ({ok:true, service} — what a POST turned into
  // a GET by a redirect returns) is NOT a written grade: it carries no
  // row, so it must fail, never silently succeed.
  const getShapedStub = async () => Response.json({ ok: true, service: "shafawy-grades" });
  assert.deepEqual(await postShafawyGrade("https://script.example/exec", "s3cr3t", grade, getShapedStub), { ok: false, error: "shafawy-unreadable" });

  // Script says no, or the network dies: an error object, never a throw.
  const noStub = async () => Response.json({ ok: false, error: "unauthorized" });
  assert.deepEqual(await postShafawyGrade("https://script.example/exec", "s3cr3t", grade, noStub), { ok: false, error: "shafawy-unreadable" });
  const deadStub = async () => { throw new Error("down"); };
  assert.deepEqual(await postShafawyGrade("https://script.example/exec", "s3cr3t", grade, deadStub), { ok: false, error: "shafawy-unreachable" });
});
