#!/usr/bin/env node
/**
 * De-dupe a JSONL file by Job ID (case-insensitive) or URL.
 * Normalizes keys: JobId|jobId|ID, JobURL|jobUrl|url.
 * Usage: node scripts/dedupe-jsonl.js <in.jsonl> <out.jsonl>
 */
const fs = require("fs");

if (process.argv.length < 4) {
  console.error("Usage: node scripts/dedupe-jsonl.js <in.jsonl> <out.jsonl>");
  process.exit(1);
}

const [, , inPath, outPath] = process.argv;

const seen = new Set();
let written = 0;
const out = fs.createWriteStream(outPath, { flags: "w" });

function normId(row) {
  return (row.JobId || row.jobId || row.ID || row.Id || row.id || "")
    .toString()
    .trim();
}
function normUrl(row) {
  return (row.JobURL || row.jobUrl || row.url || "").toString().trim();
}

const lines = fs.existsSync(inPath)
  ? fs.readFileSync(inPath, "utf8").split(/\r?\n/)
  : [];
for (const line of lines) {
  if (!line.trim()) continue;
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    continue;
  }

  const key = (normId(row) || normUrl(row)).toLowerCase();
  if (!key) continue;
  if (seen.has(key)) continue;
  seen.add(key);

  out.write(JSON.stringify(row) + "\n");
  written++;
}
out.end();
out.on("finish", () => {
  console.log(`[dedupe-jsonl] wrote ${outPath} (${written} unique)`);
});
