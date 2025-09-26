// scripts/login-once.js
// Usage: node scripts/login-once.js "<PROFILE_DIR>" --headful
//
// Opens headfully, you sign in once, and the persistent profile is saved.
// All other scripts reuse that profile and stay logged in.

const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const profileDir = process.argv[2];
const headful = process.argv.includes("--headful");

if (!profileDir) {
  console.error('Usage: node scripts/login-once.js "<PROFILE_DIR>" --headful');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

(async () => {
  fs.mkdirSync(profileDir, { recursive: true });

  // IMPORTANT: do NOT set channel; always use Playwright's Chromium
  const ctx = await chromium.launchPersistentContext(profileDir, {
    headless: false, // must be headful for manual login
    viewport: { width: 1360, height: 860 },
    args: [
      "--disable-blink-features=AutomationControlled",
      "--no-sandbox",
      "--disable-dev-shm-usage",
    ],
  });

  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);

  log("Opening Dice home…");
  await page.goto("https://www.dice.com/", { waitUntil: "domcontentloaded" });

  // Cookie banners
  try {
    await page.locator("#onetrust-accept-btn-handler").click({ timeout: 2000 });
  } catch {}
  try {
    await page
      .locator('button:has-text("Accept All")')
      .click({ timeout: 2000 });
  } catch {}

  // Already logged in?
  const already = await page
    .locator(
      'a[href*="dashboard"], a[href*="profile"], [data-testid*="avatar"]'
    )
    .first()
    .isVisible()
    .catch(() => false);
  if (!already) {
    const signIn = page
      .locator(
        'a:has-text("Sign In"), a:has-text("Login"), button:has-text("Sign In")'
      )
      .first();
    await signIn.click({ timeout: 10000 }).catch(() => {});
    log("Please complete login (email/password/MFA) in the browser…");

    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      const ok = await page
        .locator(
          'a[href*="dashboard"], a[href*="profile"], [data-testid*="avatar"]'
        )
        .first()
        .isVisible()
        .catch(() => false);
      if (ok) break;
      await sleep(800);
    }
  }

  const ok = await page
    .locator(
      'a[href*="dashboard"], a[href*="profile"], [data-testid*="avatar"]'
    )
    .first()
    .isVisible()
    .catch(() => false);
  if (!ok) {
    log("❌ Login not detected. Close and try again.");
    await ctx.close();
    process.exit(2);
  }

  // Optional storage snapshot
  try {
    const statePath = path.join(profileDir, "playwright-storage-state.json");
    const state = await ctx.storageState();
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
    log("Saved storageState →", statePath);
  } catch {}

  log("✅ Login saved to profile:", profileDir);
  await ctx.close();
})();
