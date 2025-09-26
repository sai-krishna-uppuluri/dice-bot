// scripts/jsonl-to-excel.js
// Usage:
//   node scripts/jsonl-to-excel.js <jsonl_path_or_dir> <output_xlsx_path>
// Behavior:
// - If first arg is a file, converts it.
// - If it's a directory, converts "<dir>/jobs_latest.jsonl".
// - Adds a "job_date" (today, local tz) column.
// - Writes both XLSX and CSV (same basename).
//
const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");

const inArg = process.argv[2];
const outXlsx = process.argv[3] || "outputs/jobs_latest.xlsx";

if (!inArg) {
  console.error(
    "Usage: node scripts/jsonl-to-excel.js <jsonl_path_or_dir> <output_xlsx_path>"
  );
  process.exit(1);
}

let jsonlPath = inArg;
if (fs.existsSync(inArg) && fs.lstatSync(inArg).isDirectory()) {
  jsonlPath = path.join(inArg, "jobs_latest.jsonl");
}
if (!fs.existsSync(jsonlPath) || fs.lstatSync(jsonlPath).isDirectory()) {
  console.error(`Input JSONL not found or is a directory: ${jsonlPath}`);
  process.exit(1);
}

const lines = fs.readFileSync(jsonlPath, "utf8").trim().split(/\r?\n/);
const today = new Date();
const yyyy = today.getFullYear();
const mm = String(today.getMonth() + 1).padStart(2, "0");
const dd = String(today.getDate()).padStart(2, "0");
const job_date = `${yyyy}-${mm}-${dd}`;

const rows = [];
for (const line of lines) {
  if (!line.trim()) continue;
  let obj = {};
  try {
    obj = JSON.parse(line);
  } catch {}
  rows.push({
    job_date,
    url: obj.url || "",
    title: obj.title || "",
  });
}

const wb = XLSX.utils.book_new();
const ws = XLSX.utils.json_to_sheet(rows);
XLSX.utils.book_append_sheet(wb, ws, "jobs_latest");
fs.mkdirSync(path.dirname(outXlsx), { recursive: true });
XLSX.writeFile(wb, outXlsx);

const outCsv = outXlsx.replace(/\.xlsx$/i, ".csv");
const csv = XLSX.utils.sheet_to_csv(ws);
fs.writeFileSync(outCsv, csv);

console.log(`Wrote ${outXlsx} and ${path.basename(outCsv)}`);
