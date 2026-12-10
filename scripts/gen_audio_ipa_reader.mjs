// Generate dictionary audio by using ipa-reader.com itself.
// The site selects Amazon Polly anonymously, with VoiceId Miguel and IPA input.
// No AWS account, AWS keys, or paid API credentials are needed in this workflow.
// Words whose Coptic spelling contains ϣ (Shai), ⲃ (Vida) or ϫ (Janja)
// are built with VoiceId Salli [US English] instead (see IPA_VOICE_SALLI below).
// Words whose Coptic spelling contains ϭ (Shima, including capital Ϭ)
// are built with VoiceId Zeina [Arabic] instead (user 8 Dec 2026) —
// Zeina wins when a word contains both ϭ and a Salli letter.
// (119 ϫ-words also contain ϭ and stay Zeina under that rule — user 10 Dec 2026
// ordered "any word containing ϫ" to Salli; the overlap is flagged for his call.)
// Usage: node scripts/gen_audio_ipa_reader.mjs <outDir> [limit]

import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, rm, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import records from "../data/dictionary.json" with { type: "json" };
import { SINGLE_WORD_MARKER } from "../src/ogg-repeat.js";

const run = promisify(execFile);
const SITE = "https://ipa-reader.com/";
const VOICE = process.env.IPA_VOICE ?? "Miguel";
// Voice for words whose Coptic spelling contains ϣ (Shai), ⲃ (Vida,
// including capital Ⲃ), ⲥ (Sigma, including capital Ⲥ) or ϫ (Janja,
// including capital Ϫ). Salli is the
// site's own default voice (US English, standard Polly engine).
const SALLI_VOICE = process.env.IPA_VOICE_SALLI ?? "Salli";
const SALLI_LETTERS = ["ϣ", "ⲃ", "Ⲃ", "ⲥ", "Ⲥ", "ϫ", "Ϫ"];
// Voice for words whose Coptic spelling contains ϭ (Shima, including
// capital Ϭ). Zeina [Arabic] (user 8 Dec 2026). Zeina wins over Salli:
// a word with both ϭ and a Salli letter (320 of the 933 ϭ-words) is
// built with Zeina, because the user's rule is "any word containing ϭ".
const ZEINA_VOICE = process.env.IPA_VOICE_ZEINA ?? "Zeina";
const ZEINA_LETTERS = ["ϭ", "Ϭ"];
function voiceForRecord(record) {
  const coptic = String(record?.coptic ?? "");
  if (ZEINA_LETTERS.some((letter) => coptic.includes(letter))) return ZEINA_VOICE;
  return SALLI_LETTERS.some((letter) => coptic.includes(letter)) ? SALLI_VOICE : VOICE;
}
const RATE = Number(process.env.IPA_SLOW_FACTOR ?? 0.75);
const REPEATS = Math.max(1, Number(process.env.IPA_REPEATS ?? 3));
const BREAK_MS = Math.max(0, Number(process.env.IPA_BREAK_MS ?? 700));
const OUTPUT_SAMPLE_RATE = 16000;
const OUTPUT_BITRATE = "16k";
const OPUS_APPLICATION = "voip";
const OPUS_FRAME_DURATION = 60;
const WORKERS = Math.max(1, Number(process.env.IPA_WORKERS ?? 1));
const limit = Number(process.argv[3] ?? 0) || Infinity;
const outDir = path.resolve(process.argv[2] ?? "audio-out");
if (!(RATE >= 0.5 && RATE <= 2)) throw new Error("IPA_SLOW_FACTOR must be between 0.5 and 2");

function safeFilePart(value) {
  return String(value ?? "").normalize("NFC")
    .replace(/[\\/:*?"<>|\r\n]/gu, " ").replace(/\s+/gu, " ").trim()
    .replace(/[. ]+$/gu, "").slice(0, 180);
}
function truncateUtf8(value, maxBytes) {
  let result = "";
  let bytes = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, "utf8");
    if (bytes + size > maxBytes) break;
    result += character;
    bytes += size;
  }
  return result;
}
function audioFileName(record, id) {
  const firstArabicWord = safeFilePart(record?.meaning).split(" ")[0]
    .replace(/^[()[\]{}،,;؛:.!?]+|[()[\]{}،,;؛:.!?]+$/gu, "");
  const arabic = truncateUtf8(firstArabicWord || "voice", 64);
  const coptic = truncateUtf8(safeFilePart(record?.coptic) || "word", 96);
  return `${arabic}-${coptic}-${id}.ogg`;
}
function makeHash(ipa, fileName, voice) {
  return createHash("sha1").update(JSON.stringify({
    site: SITE,
    voice,
    rate: RATE,
    repeats: REPEATS,
    breakMs: BREAK_MS,
    ipa,
    fileName,
    output: { codec: "libopus", sampleRate: OUTPUT_SAMPLE_RATE, channels: 1, bitrate: OUTPUT_BITRATE, application: OPUS_APPLICATION, frameDuration: OPUS_FRAME_DURATION },
  })).digest("hex").slice(0, 12);
}

await mkdir(outDir, { recursive: true });
const manifestPath = path.join(outDir, "manifest.json");
const manifest = existsSync(manifestPath) ? JSON.parse(await readFile(manifestPath, "utf8")) : {};
const jobsById = new Map();
const seenIds = new Set(); // one file per id: only the FIRST record of an id counts, even when it is already done
for (const record of records) {
  if (record?.id == null || seenIds.has(String(record.id))) continue;
  seenIds.add(String(record.id));
  // The pronunciation column is authored for IPA Reader. Preserve every
  // character (including [ ], slashes, dots, and combining marks) exactly.
  const ipa = String(record?.pronunciation ?? "");
  if (!ipa.trim()) continue;
  const old = manifest[record.id];
  const oldOutput = old?.fileName ? path.join(outDir, old.fileName) : null;
  // Do not rename/rebuild existing audio just because the naming convention changed.
  const fileName = oldOutput && existsSync(oldOutput)
    ? old.fileName
    : audioFileName(record, record.id);
  const voice = voiceForRecord(record);
  const hash = makeHash(ipa, fileName, voice);
  if (old?.hash === hash && old?.fileName === fileName && existsSync(path.join(outDir, fileName))) continue;
  jobsById.set(String(record.id), { id: record.id, ipa, fileName, hash, voice });
}
const jobs = [...jobsById.values()];
const todo = jobs.slice(0, limit);
console.log(`${todo.length} pending (of ${jobs.length}); site=${SITE}; voice=${VOICE}; salliVoice=${SALLI_VOICE} (words with ϣ, ⲃ, ⲥ or ϫ); zeinaVoice=${ZEINA_VOICE} (words with ϭ, wins over Salli); slow=${RATE}; repeats=${REPEATS}; pause=${BREAK_MS}ms; workers=${WORKERS}`);

async function downloadFromReader(page, ipa, voice) {
  await page.goto(SITE, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.locator(`#polly-voice option[value="${voice}"]`).waitFor({ state: "attached", timeout: 60000 });
  await page.locator(".select-styled").click();
  await page.locator(`li[rel="${voice}"]`).click();
  await page.fill("#ipa-text", ipa);
  await page.click("#submit");
  const audio = page.locator("audio").last();
  await audio.waitFor({ state: "attached", timeout: 60000 });
  const url = await audio.locator("source").getAttribute("src");
  if (!url) throw new Error("IPA Reader returned no audio URL");
  const response = await page.request.get(url, { headers: { Referer: SITE } });
  if (!response.ok()) throw new Error(`Audio download failed: HTTP ${response.status()}`);
  return new Uint8Array(await response.body());
}

async function toTelegramOgg(mp3, id) {
  const input = path.join(tmpdir(), `ipa-reader-${id}-${process.pid}.mp3`);
  const output = path.join(tmpdir(), `ipa-reader-${id}-${process.pid}.ogg`);
  try {
    await writeFile(input, mp3);
    const audioLabels = Array.from({ length: REPEATS }, (_, index) => `[a${index}]`).join("");
    const pauseCount = Math.max(0, REPEATS - 1);
    const silenceLabels = Array.from({ length: pauseCount }, (_, index) => `[s${index}]`).join("");
    const sequence = Array.from({ length: REPEATS * 2 - 1 }, (_, index) => index % 2 === 0 ? `[a${index / 2}]` : `[s${(index - 1) / 2}]`).join("");
    const filter = [
      `[0:a]atempo=${RATE},aformat=sample_rates=${OUTPUT_SAMPLE_RATE}:channel_layouts=mono,asplit=${REPEATS}${audioLabels}`,
      pauseCount ? `anullsrc=r=${OUTPUT_SAMPLE_RATE}:cl=mono:d=${BREAK_MS / 1000},asplit=${pauseCount}${silenceLabels}` : "",
      `${sequence}concat=n=${REPEATS * 2 - 1}:v=0:a=1[out]`,
    ].filter(Boolean).join(";");
    await run("ffmpeg", ["-loglevel", "error", "-y", "-i", input, "-filter_complex", filter, "-map", "[out]", "-ac", "1", "-ar", String(OUTPUT_SAMPLE_RATE), "-c:a", "libopus", "-application", OPUS_APPLICATION, "-vbr", "on", "-compression_level", "10", "-b:a", OUTPUT_BITRATE, "-frame_duration", String(OPUS_FRAME_DURATION), ...(REPEATS === 1 ? ["-metadata", `comment=${SINGLE_WORD_MARKER}`] : []), output], { maxBuffer: 1024 * 1024 });
    return new Uint8Array(await readFile(output));
  } finally {
    await rm(input, { force: true });
    await rm(output, { force: true });
  }
}

let next = 0;
let done = 0;
let failed = 0;
let fatal = null;
async function worker() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  try {
    while (!fatal) {
      const job = todo[next++];
      if (!job) break;
      try {
        console.log(`Generating ${job.id}: ${job.ipa} (voice=${job.voice})`);
        const mp3 = await downloadFromReader(page, job.ipa, job.voice);
        const ogg = await toTelegramOgg(mp3, job.id);
        await writeFile(path.join(outDir, job.fileName), ogg);
        manifest[job.id] = { hash: job.hash, fileName: job.fileName };
        done++;
        if (done % 10 === 0) await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
      } catch (error) {
        failed++;
        const message = String(error?.message ?? error).split("\n")[0];
        console.error(`word ${job.id} failed: ${message}`);
        if (/blocked|forbidden|429|too many|captcha/iu.test(message)) fatal = error;
      }
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  } finally {
    await browser.close();
  }
}
await Promise.all(Array.from({ length: Math.min(WORKERS, Math.max(1, todo.length)) }, worker));
await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
const audioIndex = {};
for (const record of records) {
  const entry = manifest[record.id];
  if (entry?.fileName) audioIndex[record.id] = entry.fileName;
}
await writeFile(path.join(outDir, "audio-index.json"), `${JSON.stringify(audioIndex, null, 2)}\n`);

// Cleanup: delete orphaned audio files (old versions no longer referenced by any word id).
// Each word id has exactly ONE current fileName in audioIndex; any other .ogg is stale.
const currentFiles = new Set(Object.values(audioIndex));
const allFiles = await readdir(outDir);
let deleted = 0;
for (const file of allFiles) {
  if (!file.endsWith(".ogg")) continue;
  if (!currentFiles.has(file)) {
    await rm(path.join(outDir, file), { force: true });
    deleted += 1;
  }
}
if (deleted) console.log(`cleaned up ${deleted} stale audio file(s) (one voice per word id)`);

if (fatal) throw fatal;
if (failed && done === 0) throw new Error(`All IPA Reader jobs failed (${failed})`);
console.log(`done: ${done} generated, ${failed} failed`);
