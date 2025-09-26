// scripts/apply-from-excel.js
// Usage:
//   APPLY=1 SKIP_SUBMIT=0 HEADLESS=1 node scripts/apply-from-excel.js <xlsx_path> "<PROFILE_DIR>"
//
// Reads column "url" from the sheet, opens each job in the same persistent context,
// waits for Easy Apply to stabilize, clicks through with the already-existing resume,
// hits Next and finally Submit.
//
// Relies on scripts/apply-dice.js to do a single apply robustly.
//
const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");
const { spawn } = require("child_process");

const xlsxPath = process.argv[2];
const profileDir = process.argv[3];

if (!xlsxPath || !profileDir) {
  console.error(
    'Usage: node scripts/apply-from-excel.js <xlsx_path> "<PROFILE_DIR>"'
  );
  process.exit(1);
}

const wb = XLSX.readFile(xlsxPath);
const sheet = wb.Sheets[wb.SheetNames[0]];
const rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });

const urls = rows.map((r) => r.url).filter(Boolean);
console.log(`[apply-from-excel] total jobs found in excel: ${urls.length}`);

let idx = 0;
function runNext() {
  if (idx >= urls.length) return;
  const url = urls[idx++];
  console.log(`[${idx}/${urls.length}] ${url}`);

  const args = [
    "scripts/apply-dice.js",
    url,
    profileDir,
    // resume path is not needed anymore — we rely on existing resume on Dice
    // pass empty to match the same signature used before
    "",
  ];

  const child = spawn("node", args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });
  child.stdout.on("data", (d) => process.stdout.write(d));
  child.stderr.on("data", (d) => process.stdout.write(d));
  child.on("close", () => runNext());
}
runNext();
