// scripts/apply-dice.js
// Usage:
//   node scripts/apply-dice.js "<JOB_URL>" "<PROFILE_DIR>" "<RESUME_PATH (unused)>"
//
// NOTES
// - We intentionally DO NOT replace/upload the resume. We keep whatever is on Dice.
// - We only mark applied:true when we actually press a real Submit and see confirmation.
// - Login persistence is handled via launchPersistentContext(userDataDir).
//
// Env knobs:
//   APPLY=0|1               (0 = do everything except final submit click; 1 = click submit)
//   SKIP_SUBMIT=0|1         (alias of APPLY=0; if set=1 we won’t submit even if APPLY=1)
//   HEADLESS=0|1            (default 0)
//   SLOWMO_MS=number        (default 0)
//   NAV_TIMEOUT_MS=number   (default 25000)
//   STEP_TIMEOUT_MS=number  (default 12000)
//   ABORT_IMAGES=0|1        (default 1; abort images/ads/fonts for speed)
//   KEEP_OPEN=0|1           (leave browser open on error)

const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ENV = {
  APPLY: process.env.APPLY === "1",
  SKIP_SUBMIT: process.env.SKIP_SUBMIT === "1",
  HEADLESS: process.env.HEADLESS === "1" ? true : false,
  SLOWMO_MS: Number(process.env.SLOWMO_MS || 0),
  NAV_TIMEOUT_MS: Number(process.env.NAV_TIMEOUT_MS || 25000),
  STEP_TIMEOUT_MS: Number(process.env.STEP_TIMEOUT_MS || 12000),
  ABORT_IMAGES: process.env.ABORT_IMAGES !== "0",
  KEEP_OPEN: process.env.KEEP_OPEN === "1",
};

const [jobUrl, userDataDir] = process.argv.slice(2);
if (!jobUrl || !userDataDir) {
  console.error(
    'Usage: node scripts/apply-dice.js "<JOB_URL>" "<PROFILE_DIR>" "<RESUME_PATH (unused)>"'
  );
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const log = (...a) => console.log(now(), ...a);

function hr(ms) {
  return `${ms}ms`;
}

async function launchContext(userDataDir) {
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    headless: ENV.HEADLESS,
    slowMo: ENV.SLOWMO_MS,
    viewport: { width: 1360, height: 820 },
    args: [
      "--disable-blink-features=AutomationControlled",
      "--no-sandbox",
      "--disable-features=IsolateOrigins,site-per-process",
      "--disable-dev-shm-usage",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
    ],
  });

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

async function stealthify(page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3] });
    Object.defineProperty(navigator, "languages", {
      get: () => ["en-US", "en"],
    });
  });
}

async function acceptBanners(page) {
  const sels = [
    "#onetrust-accept-btn-handler",
    'button:has-text("Accept All")',
    'button:has-text("Accept")',
    'button:has-text("Agree")',
    'button:has-text("I Accept")',
    'button:has-text("Got it")',
  ];
  for (const sel of sels) {
    try {
      const b = page.locator(sel).first();
      await b.waitFor({ state: "visible", timeout: 500 }).catch(() => {});
      if (await b.isVisible().catch(() => false))
        await b.click({ timeout: 500 }).catch(() => {});
    } catch {}
  }
}

async function ensureNotOnLogin(page) {
  const url = new URL(page.url());
  if (/(^|\/)(auth|login)(\/|$)/i.test(url.pathname)) {
    throw new Error(
      'Dice redirected to login — profile is not logged in. Run: node scripts/login-once.js "<PROFILE_DIR>" --headful'
    );
  }
}

async function waitForEasyApply(page) {
  // Dice sometimes swaps "Apply now" → "Easy apply" after a brief JS load.
  const sels = [
    'button:has-text("Easy apply")',
    'button:has-text("Apply now")',
    '[data-testid*="apply"]',
    'a:has-text("Easy apply")',
    'a:has-text("Apply now")',
  ];
  const t0 = Date.now();
  while (Date.now() - t0 < 10000) {
    for (const sel of sels) {
      const el = page.locator(sel).first();
      if (await el.isVisible().catch(() => false)) return sel;
    }
    await sleep(150);
  }
  return null;
}

async function clickApplyNow(page) {
  await acceptBanners(page);
  const sel = await waitForEasyApply(page);
  if (sel) {
    log("clickApplyNow → clicking", sel.replace(/\s+/g, " "));
    await page
      .locator(sel)
      .first()
      .click({ timeout: 4000 })
      .catch(() => {});
    // give the SPA time to navigate / mount apply widget
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    return true;
  }
  return false;
}

async function waitForApplySurface(page) {
  // Detect we are on apply surface (URL or controls present)
  const t0 = Date.now();
  while (Date.now() - t0 < 12000) {
    const u = page.url();
    if (/\/apply(\?|$|\/)/i.test(u)) return true;
    const hasFormBit = await page
      .locator(
        [
          'button:has-text("Next")',
          'button:has-text("Continue")',
          'button:has-text("Save & Continue")',
          'button:has-text("Review")',
          'button:has-text("Submit")',
          'button:has-text("Replace resume")',
          'button:has-text("Upload resume")',
        ].join(", ")
      )
      .first()
      .isVisible()
      .catch(() => false);
    if (hasFormBit) return true;
    await sleep(150);
  }
  return false;
}

async function closeResumeDialogIfOpen(page) {
  // If a modal opened because the site tried to force a resume change, close it.
  const closers = [
    'button[aria-label="Close"]',
    'button:has-text("Cancel")',
    'button:has-text("Never mind")',
    'button:has-text("Back")',
    'div[role="dialog"] button:has-text("Cancel")',
  ];
  for (const sel of closers) {
    const btn = page.locator(sel).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click().catch(() => {});
      // brief settle
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      break;
    }
  }
}

async function advanceToReviewOrSubmit(page, maxSteps = 8) {
  // Keep clicking Next/Continue/Review while **avoiding any Replace/Upload resume flows**
  const nexts = [
    'button:has-text("Next")',
    'button:has-text("Continue")',
    'button:has-text("Save & Continue")',
    'button:has-text("Review")',
    'button:has-text("Confirm")',
  ];
  const submitQuery = [
    'button:has-text("Submit")',
    'button:has-text("Send application")',
    'button[type="submit"]',
    'input[type="submit"]',
  ].join(", ");

  for (let i = 0; i < maxSteps; i++) {
    await acceptBanners(page);
    await closeResumeDialogIfOpen(page);

    // If submit already present, stop advancing.
    const hasSubmit = await page
      .locator(submitQuery)
      .first()
      .isVisible()
      .catch(() => false);
    if (hasSubmit) return;

    // Find a usable Next/Continue button
    let clicked = false;
    for (const sel of nexts) {
      const btn = page.locator(sel).first();
      if (
        (await btn.isVisible().catch(() => false)) &&
        !(await btn.isDisabled().catch(() => false))
      ) {
        await btn.click({ timeout: 2500 }).catch(() => {});
        clicked = true;
        // Allow navigation/render
        await page.waitForLoadState("domcontentloaded").catch(() => {});
        break;
      }
    }
    if (!clicked) {
      // Sometimes the page needs a scroll to enable the next button
      for (let s = 0; s < 3; s++) {
        await page.mouse.wheel(0, 1200);
        await sleep(120);
      }
      // try one more time
      for (const sel of nexts) {
        const btn = page.locator(sel).first();
        if (
          (await btn.isVisible().catch(() => false)) &&
          !(await btn.isDisabled().catch(() => false))
        ) {
          await btn.click({ timeout: 2500 }).catch(() => {});
          await page.waitForLoadState("domcontentloaded").catch(() => {});
          clicked = true;
          break;
        }
      }
    }
    if (!clicked) break;
  }
}

async function submitIfPossible(page) {
  if (!ENV.APPLY || ENV.SKIP_SUBMIT) {
    return { submitted: false, reason: "DRY_RUN_OR_SKIP" };
  }

  const submiters = [
    'button:has-text("Submit")',
    'button:has-text("Send application")',
    'button[type="submit"]',
    'input[type="submit"]',
  ];

  // Scroll to bottom to reveal submit
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, 1400);
    await sleep(120);
  }

  for (const sel of submiters) {
    const btn = page.locator(sel).first();
    if (
      (await btn.isVisible().catch(() => false)) &&
      !(await btn.isDisabled().catch(() => false))
    ) {
      await btn.click({ timeout: 3000 }).catch(() => {});
      // Wait for either success URL or a success message
      const ok = await waitForSubmitted(page, 12000);
      return ok
        ? { submitted: true }
        : { submitted: false, reason: "SUBMIT_CLICKED_NO_CONFIRM" };
    }
  }
  return { submitted: false, reason: "SUBMIT_NOT_FOUND_OR_DISABLED" };
}

async function waitForSubmitted(page, timeoutMs = 10000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const u = page.url();
    if (/application-submitted/i.test(u)) return true;
    const body = await page
      .locator("body")
      .innerText()
      .catch(() => "");
    const txt = (body || "").toLowerCase();
    if (
      txt.includes("application submitted") ||
      txt.includes("thanks for applying") ||
      txt.includes("thank you for applying")
    )
      return true;
    await sleep(250);
  }
  return false;
}

(async () => {
  const tStart = Date.now();
  const ctx = await launchContext(userDataDir);
  const page = await ctx.newPage();

  page.setDefaultNavigationTimeout(ENV.NAV_TIMEOUT_MS);
  page.setDefaultTimeout(ENV.STEP_TIMEOUT_MS);
  await stealthify(page);

  try {
    log("goto →", jobUrl);
    const t0 = Date.now();
    await page.goto(jobUrl, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    log("loaded job in", hr(Date.now() - t0));

    await acceptBanners(page);
    await ensureNotOnLogin(page);

    const clicked = await clickApplyNow(page);
    if (!clicked) {
      throw new Error("APPLY_BUTTON_NOT_FOUND");
    }

    const hasApply = await waitForApplySurface(page);
    if (!hasApply) {
      throw new Error("APPLY_FLOW_NOT_LOADED");
    }

    // We do NOT touch resume. Close any resume modal if it appeared.
    await closeResumeDialogIfOpen(page);

    // Advance through steps until Submit becomes available
    await advanceToReviewOrSubmit(page, 10);

    // Try to submit
    const submitRes = await submitIfPossible(page);
    log(
      "submitIfPossible →",
      submitRes.submitted ? "submitted" : submitRes.reason
    );

    // Final JSON
    console.log(
      JSON.stringify({
        ok: true,
        jobUrl,
        applied: !!submitRes.submitted,
        mode: ENV.APPLY && !ENV.SKIP_SUBMIT ? "LIVE" : "DRY",
        note: submitRes.reason || null,
        finalUrl: page.url(),
        totalMs: Date.now() - tStart,
      })
    );
  } catch (e) {
    // Save context for debugging
    try {
      await page
        .screenshot({ path: "apply-error.png", fullPage: true })
        .catch(() => {});
      fs.writeFileSync("apply-error.html", await page.content());
    } catch {}
    console.error(
      JSON.stringify({
        ok: false,
        jobUrl,
        error: (e && e.message) || String(e),
      })
    );
    if (!ENV.KEEP_OPEN) process.exit(2);
  } finally {
    if (!ENV.KEEP_OPEN) await ctx.close();
  }
})();
