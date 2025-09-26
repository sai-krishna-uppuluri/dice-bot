// scripts/jsonl-to-excel-multiday.js
// Usage:
//   node scripts/jsonl-to-excel-multiday.js <jsonl_path> <master_xlsx_path>
//
// Appends today's rows to a "jobs_master" sheet (vertical growth).
//
const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");

const jsonlPath = process.argv[2];
const masterXlsx = process.argv[3] || "outputs/jobs_master.xlsx";

if (
  !jsonlPath ||
  !fs.existsSync(jsonlPath) ||
  fs.lstatSync(jsonlPath).isDirectory()
) {
  console.error("Provide a JSONL file path.");
  process.exit(1);
}

const lines = fs.readFileSync(jsonlPath, "utf8").trim().split(/\r?\n/);
if (!lines.length) {
  console.log("[multiday] no rows in input; nothing to append.");
  process.exit(0);
}
const today = new Date();
const job_date = today.toISOString().slice(0, 10);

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

let wb, ws;
if (fs.existsSync(masterXlsx)) {
  wb = XLSX.readFile(masterXlsx);
  ws = wb.Sheets["jobs_master"];
  if (!ws) {
    ws = XLSX.utils.json_to_sheet([]);
    XLSX.utils.book_append_sheet(wb, ws, "jobs_master");
  }
} else {
  wb = XLSX.utils.book_new();
  ws = XLSX.utils.json_to_sheet([]);
  XLSX.utils.book_append_sheet(wb, ws, "jobs_master");
}

// Append
const existing = XLSX.utils.sheet_to_json(ws, { defval: "" });
const combined = existing.concat(rows);
const newWs = XLSX.utils.json_to_sheet(combined);
wb.Sheets["jobs_master"] = newWs;

fs.mkdirSync(path.dirname(masterXlsx), { recursive: true });
XLSX.writeFile(wb, masterXlsx);
console.log(`[multiday] appended ${rows.length} rows → ${masterXlsx}`);
