import test from "node:test";
import assert from "node:assert/strict";
import {
  LEARN_SHEET_ID,
  learnSheetCsvUrl,
  parseCsvRows,
  driveIdFromUrl,
  buildLearnLevels,
  countLearnItems,
  renderLearnManifest,
} from "../scripts/generate-learn-manifest.mjs";

// ---------------------------------------------------------------------------
// Learn-manifest generator (auto-sync: the deploy workflow's sync job runs
// it every 30 minutes against the live "learn" tab; a changed manifest is
// committed, deployed, and the Worker's scheduled tick re-imports the
// changed media). The builder is pure: the same Sheet rows always build
// the same levels, so an unchanged Sheet produces a byte-identical file
// and the sync job commits nothing.
// ---------------------------------------------------------------------------

// Serialize rows the way the sheet's CSV export does: every field quoted,
// inner quotes doubled, CRLF line endings.
const csv = (rows) =>
  rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n") + "\r\n";

test("learn-manifest-generator: csv url points at the coptic learn tab", () => {
  assert.equal(LEARN_SHEET_ID, "1kZKjF2KDsGT0HslGSenN-pDTzx4FpX0QDPqX0ZOnriY");
  assert.ok(learnSheetCsvUrl().includes(LEARN_SHEET_ID));
  assert.ok(learnSheetCsvUrl().includes("tqx=out:csv"));
  assert.ok(learnSheetCsvUrl().includes("sheet=learn"));
});

test("learn-manifest-generator: drive ids from /d/ links and ?id= links", () => {
  assert.equal(driveIdFromUrl("https://drive.google.com/file/d/ABC123_xyz/view?usp=sharing"), "ABC123_xyz");
  assert.equal(driveIdFromUrl("https://drive.google.com/open?id=ABC123_xyz"), "ABC123_xyz");
  assert.equal(driveIdFromUrl("https://drive.google.com/uc?export=download&id=ABC123_xyz"), "ABC123_xyz");
  assert.equal(driveIdFromUrl("not a link"), "");
  assert.equal(driveIdFromUrl(""), "");
});

test("learn-manifest-generator: parses csv rows and builds levels in user order", () => {
  const rows = parseCsvRows(
    csv([
      ["المستوى", "اسم زر الدرس بداخل المستوى", "وصف الدرس", "رابط الفيديو", "الشفوي", "الامتحان", "الملخص", "الاستثناء"],
      [1, "الدرس الاول", "الدرس الاول", "https://drive.google.com/file/d/VID1/view", "https://drive.google.com/file/d/PHOTO1/view", "https://docs.google.com/forms/d/FORM1/edit", "", "تجاهلني"],
      [2, "الدرس الثاني", "الدرس الثاني", "https://drive.google.com/file/d/VID2/view", "اكتب التمرين هنا", "https://docs.google.com/forms/d/FORM2/edit", "https://drive.google.com/file/d/SUM2/view", ""],
      ["", "", "", "", "", "", "", ""],
    ]),
  );
  assert.equal(rows.length, 4);
  assert.equal(rows[1][0], "1");
  assert.equal(rows[1][4], "https://drive.google.com/file/d/PHOTO1/view");
  const levels = buildLearnLevels(rows);
  assert.equal(levels.length, 2);
  assert.equal(levels[0].id, "m_learn_l1");
  assert.equal(levels[0].lessons.length, 1);
  assert.equal(levels[0].lessons[0].id, "m_learn_l1_01");
  assert.deepEqual(
    levels[0].lessons[0].items.map((i) => i.key),
    ["video", "oral", "exam"],
  );
  assert.equal(levels[0].lessons[0].items[0].driveId, "VID1");
  // Level 2: column E is exercise TEXT (not a photo) and column G is the
  // summary photo; item order is video → summary → exercise → exam.
  const l2 = levels[1].lessons[0];
  assert.deepEqual(
    l2.items.map((i) => i.key),
    ["video", "summary", "exercise", "exam"],
  );
  assert.equal(l2.items.find((i) => i.key === "exercise").kind, "text");
  assert.equal(l2.items.find((i) => i.key === "exercise").text, "اكتب التمرين هنا");
  assert.equal(l2.items.find((i) => i.key === "summary").driveId, "SUM2");
  // Column H is ignored entirely (the "تجاهلني" cell changes nothing).
  assert.deepEqual(countLearnItems(levels), { lessons: 2, videos: 2, photos: 2, forms: 2, texts: 1 });
});

test("learn-manifest-generator: rows without a header keep the first lesson", () => {
  // Regression test for 2026-11-13: the old out:json fetch returned data
  // rows only (the labels lived in table.cols), so a blind slice(1)
  // dropped the first lesson — the L1 intro video "فيديو تعريفي عن اللغة
  // القبطية" — and the manifest shipped with 26 lessons instead of 27.
  // CSV includes the header, but buildLearnLevels must still detect it
  // instead of assuming it is there.
  const levels = buildLearnLevels([
    [1, "فيديو تعريفي عن اللغة القبطية", "فيديو تعريفي عن اللغة القبطية", "https://drive.google.com/file/d/VID0/view", "", "", "", ""],
    [1, "مقدمة عن حروف اللغة القبطية", "مقدمة عن حروف اللغة القبطية", "https://drive.google.com/file/d/VID1/view", "", "", "", ""],
    [2, "الدرس الاول", "الدرس الاول", "https://drive.google.com/file/d/VID2/view", "", "", "", ""],
  ]);
  assert.equal(levels[0].lessons.length, 2);
  assert.equal(levels[0].lessons[0].id, "m_learn_l1_01");
  assert.equal(levels[0].lessons[0].title, "فيديو تعريفي عن اللغة القبطية");
  assert.equal(levels[0].lessons[1].id, "m_learn_l1_02");
  assert.equal(levels[1].lessons.length, 1);
  assert.equal(levels[1].lessons[0].id, "m_learn_l2_01");
});

test("learn-manifest-generator: rejects bad rows instead of writing a broken manifest", () => {
  const header = ["المستوى", "الاسم", "الوصف", "الفيديو", "الشفوي", "الامتحان", "الملخص", "H"];
  assert.throws(() => buildLearnLevels([header, [1, "", "", "https://drive.google.com/file/d/V/view", "", "", "", ""]]), /no lesson name/);
  assert.throws(
    () => buildLearnLevels([header, [1, "x".repeat(41), "", "https://drive.google.com/file/d/V/view", "", "", "", ""]]),
    /over 40 chars/,
  );
  assert.throws(() => buildLearnLevels([header, [1, "درس بلا محتوى", "", "", "", "", "", ""]]), /no items/);
  assert.throws(
    () => buildLearnLevels([header, [1, "درس", "", "https://drive.google.com/file/d/V/view", "", "not-a-url", "", ""]]),
    /Bad Forms URL/,
  );
});

test("learn-manifest-generator: csv quoting survives commas, quotes and newlines", () => {
  // Exercise texts and lesson names can contain commas, quotes and line
  // breaks; the quoted-field parser must keep them inside one cell.
  const rows = parseCsvRows(
    csv([
      ["المستوى", "اسم زر الدرس", "وصف", "فيديو", "تمرين", "امتحان", "ملخص", ""],
      [2, "درس, فيه فاصلة", "وصف", "https://drive.google.com/file/d/VID9/view", 'اكتب "سلام"\nفي سطرين', "", "", ""],
    ]),
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[1][1], "درس, فيه فاصلة");
  assert.equal(rows[1][4], 'اكتب "سلام"\nفي سطرين');
  const levels = buildLearnLevels(rows);
  assert.equal(levels[1].lessons[0].items.find((i) => i.key === "exercise").text, 'اكتب "سلام"\nفي سطرين');
  // An empty or garbage body yields no lesson rows (main() refuses those).
  assert.deepEqual(parseCsvRows(""), []);
  assert.ok(!parseCsvRows("<html>sign in</html>").some((r) => ["1", "2"].includes(r[0])));
});

test("learn-manifest-generator: rendering is deterministic", () => {
  const levels = buildLearnLevels([
    ["h", "h", "h", "h", "h", "h", "h", "h"],
    [1, "درس", "درس", "https://drive.google.com/file/d/V1/view", "", "https://docs.google.com/forms/d/F1/edit", "", ""],
  ]);
  assert.equal(renderLearnManifest(levels), renderLearnManifest(levels));
  assert.ok(renderLearnManifest(levels).includes("export const LEARN_MANIFEST_VERSION = 1;"));
  assert.ok(renderLearnManifest(levels).includes('"id": "m_learn_l1_01"'));
});
