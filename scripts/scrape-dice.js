// scripts/scrape-dice.js
// Usage:
//   node scripts/scrape-dice.js "<SEARCH_URL>" "<OUT_JSONL_PATH>" "<PROFILE_DIR?>"
//
// Notes:
// - Collects job-detail URLs directly from the results pages (robust to UI changes).
// - Optionally filters links by visiting each job page and skipping if JD has "W2 only" signals.
// - Writes JSONL with at least { url, title } (title fetched from the job page for reliability).
//
// Env:
//   HEADLESS=0|1              default 1
//   NAV_TIMEOUT_MS=30000
//   STEP_TIMEOUT_MS=12000
//   ABORT_IMAGES=0|1          default 1 (speeds up)
//   FILTER_W2=0|1             visit each job and skip if JD matches W2-only phrases
//   W2_REGEX="..."            override default W2 detection regex
//   MAX_PAGES=number          cap pagination (default 12)
//   SLOWMO_MS=0|integer

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const SEARCH_URL = process.argv[2];
const OUT_PATH = process.argv[3];
const PROFILE_DIR = process.argv[4] || null;

if (!SEARCH_URL || !OUT_PATH) {
  console.error(
    'Usage: node scripts/scrape-dice.js "<SEARCH_URL>" "<OUT_JSONL_PATH>" "<PROFILE_DIR?>"'
  );
  process.exit(1);
}

const ENV = {
  HEADLESS: process.env.HEADLESS === "0" ? false : true,
  NAV_TIMEOUT_MS: Number(process.env.NAV_TIMEOUT_MS || 30000),
  STEP_TIMEOUT_MS: Number(process.env.STEP_TIMEOUT_MS || 12000),
  ABORT_IMAGES: process.env.ABORT_IMAGES !== "0",
  FILTER_W2: process.env.FILTER_W2 === "1",
  MAX_PAGES: Number(process.env.MAX_PAGES || 12),
  SLOWMO_MS: Number(process.env.SLOWMO_MS || 0),
  W2_REGEX: new RegExp(
    process.env.W2_REGEX ||
      String(
        [
          "w\\s*2\\s*only",
          "w2\\s*only",
          "this\\s+is\\s+w2\\s+only",
          "no\\s+c2c",
          "c2c\\s*not\\s*allowed",
          "corp\\s*to\\s*corp\\s*not\\s*allowed",
          "1099\\s*not\\s*allowed",
          "only\\s*w2",
        ].join("|")
      ),
    "i"
  ),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const log = (...a) => console.log(now(), ...a);

async function launchContext() {
  const launchOpts = {
    headless: ENV.HEADLESS,
    slowMo: ENV.SLOWMO_MS,
    viewport: { width: 1360, height: 880 },
    args: [
      "--disable-blink-features=AutomationControlled",
      "--no-sandbox",
      "--disable-features=IsolateOrigins,site-per-process",
      "--disable-dev-shm-usage",
    ],
  };
  let ctx;
  if (PROFILE_DIR) {
    ctx = await chromium.launchPersistentContext(PROFILE_DIR, launchOpts);
  } else {
    ctx = await chromium.launchPersistentContext(
      fs.mkdtempSync(path.join(require("os").tmpdir(), "dice-")),
      launchOpts
    );
  }

  if (ENV.ABORT_IMAGES) {
    await ctx.route("**/*", (route) => {
      const r = route.request();
      const type = r.resourceType();
      const url = r.url();
      if (
        type === "image" ||
        type === "font" ||
        url.includes("doubleclick") ||
        url.includes("googletagmanager") ||
        url.includes("adservice") ||
        url.includes("analytics")
      ) {
        return route.abort();
      }
      route.continue();
    });
  }
  return ctx;
}

async function collectLinksOnPage(page) {
  // Wait a beat for any lazy results to appear.
  for (let i = 0; i < 4; i++) {
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await sleep(400);
  }
  // Scroll to bottom to force load.
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, 1400);
    await sleep(250);
  }
  // Extract *all* unique job-detail links
  const links = await page.evaluate(() => {
    const as = Array.from(document.querySelectorAll('a[href*="/job-detail/"]'));
    const urls = as.map((a) => a.href).filter(Boolean);
    return Array.from(new Set(urls));
  });
  return links;
}

async function getTitleAndMaybeFilter(page, url) {
  // Navigate to the job page itself (title & W2 check are reliable here)
  try {
    await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: ENV.NAV_TIMEOUT_MS,
    });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    // title (robust): prefer h1, fallback to <title>
    const title =
      (
        await page
          .locator("h1")
          .first()
          .textContent()
          .catch(() => "")
      )?.trim() ||
      (await page.title().catch(() => "")).replace(/ - Dice.*$/i, "").trim();

    if (ENV.FILTER_W2) {
      const bodyTxt =
        (await page
          .locator("body")
          .innerText({ timeout: 4000 })
          .catch(() => "")) || "";
      if (ENV.W2_REGEX.test(bodyTxt)) {
        return { skip: true, reason: "W2_ONLY_DETECTED" };
      }
    }
    return { title: title || "" };
  } catch (e) {
    return { title: "" }; // still keep the URL so we can try to apply later
  }
}

async function main() {
  const ctx = await launchContext();
  const page = await ctx.newPage();
  page.setDefaultNavigationTimeout(ENV.NAV_TIMEOUT_MS);
  page.setDefaultTimeout(ENV.STEP_TIMEOUT_MS);

  // ensure output file exists/truncated
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, "");

  try {
    let pageNum = 1;
    let totalSaved = 0;

    while (pageNum <= ENV.MAX_PAGES) {
      const pageUrl =
        pageNum === 1 ? SEARCH_URL : `${SEARCH_URL}&page=${pageNum}`;
      log("goto →", pageUrl);
      await page.goto(pageUrl, {
        waitUntil: "domcontentloaded",
        timeout: ENV.NAV_TIMEOUT_MS,
      });

      const links = await collectLinksOnPage(page);
      if (!links.length) {
        log(`page ${pageNum}: no cards found → stopping.`);
        break;
      }

      // Per link: resolve title (and maybe W2 filter) by visiting job page quickly
      for (const url of links) {
        const { title, skip } = await getTitleAndMaybeFilter(page, url);
        if (skip) continue;
        fs.appendFileSync(
          OUT_PATH,
          JSON.stringify({ url, title: title || "" }) + "\n"
        );
        totalSaved++;
      }

      log(`page ${pageNum}: saved ${totalSaved} so far`);
      pageNum++;
    }

    log("done. rows =", totalSaved);
  } finally {
    await ctx.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
