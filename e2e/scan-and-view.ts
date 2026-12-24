#!/usr/bin/env bun
// E2E test: scan test project, verify existing mrc frames show WebP preview thumbnails
import { chromium } from "playwright";

const PROJECT_ROOT = import.meta.dir ? `${import.meta.dir}/..` : "..";
const TEST_MDOC = `${PROJECT_ROOT}/test/mdoc`;
const TEST_MRC = `${PROJECT_ROOT}/test/mrc`;
const BACKEND_PORT = 8099;
const FRONTEND_PORT = 3099;
const BACKEND_BIN = `${PROJECT_ROOT}/backend/target/release/ts-sv-backend`;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForServer(url: string, maxSec = 30): Promise<void> {
  for (let i = 0; i < maxSec; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await delay(1000);
  }
  throw new Error(`Server at ${url} not ready after ${maxSec}s`);
}

async function run(command: string[], options: {
  cwd?: string;
  env?: Record<string, string | undefined>;
}): Promise<number> {
  const proc = Bun.spawn(command, {
    cwd: options.cwd ?? PROJECT_ROOT,
    env: { ...process.env, ...options.env },
    stdout: "inherit",
    stderr: "inherit",
  });
  return await proc.exited;
}

async function main() {
  console.log("[e2e] E2E Test: Scan & View MRC Thumbnails");

  // 1. Ensure backend is built
  if (!(await Bun.file(BACKEND_BIN).exists())) {
    console.log("[e2e] Building backend...");
    const code = await run(["cargo", "build", "--release"], {
      cwd: `${PROJECT_ROOT}/backend`,
    });
    if (code !== 0) throw new Error("Backend build failed");
  }

  // 2. Start backend (no stdout reading to avoid lock issues)
  console.log(`[e2e] Starting backend on port ${BACKEND_PORT}...`);
  const be = Bun.spawn([BACKEND_BIN], {
    env: { ...process.env, PORT: String(BACKEND_PORT), FRONTEND_DIR: "" },
    stdout: "ignore",
    stderr: "inherit",
  });
  await waitForServer(`http://localhost:${BACKEND_PORT}/health`);
  console.log("[e2e] ✅ Backend ready");

  // 3. Build frontend
  console.log("[e2e] Building frontend...");
  const buildCode = await run(["bun", "run", "build"], {
    cwd: `${PROJECT_ROOT}/frontend`,
    env: { NEXT_PUBLIC_API_BASE: `http://localhost:${BACKEND_PORT}` },
  });
  if (buildCode !== 0) throw new Error("Frontend build failed");

  // 4. Start frontend (python http.server)
  console.log(`[e2e] Starting frontend on port ${FRONTEND_PORT}...`);
  const fe = Bun.spawn(
    [
      "python3",
      "-m",
      "http.server",
      String(FRONTEND_PORT),
      "--directory",
      `${PROJECT_ROOT}/frontend/out`,
      "--bind",
      "0.0.0.0",
    ],
    { stdout: "ignore", stderr: "inherit" },
  );
  await waitForServer(`http://localhost:${FRONTEND_PORT}`);
  console.log("[e2e] ✅ Frontend ready");

  let browser;
  try {
    // 5. Launch browser
    console.log("[e2e] Launching headless browser...");
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    page.on("console", (msg) => {
      if (msg.type() === "error") console.log(`[browser:error] ${msg.text()}`);
    });

    // 6. Navigate
    console.log("[e2e] Opening app...");
    await page.goto(`http://localhost:${FRONTEND_PORT}`, { waitUntil: "networkidle" });
    const title = await page.title();
    console.log(`[e2e] Page title: ${title}`);
    if (!title.includes("CryoET")) throw new Error("Wrong page title");

    // 7. Click Scan Project
    console.log("[e2e] Clicking Scan Project...");
    await page.waitForSelector('button:has-text("Scan Project")', { timeout: 5000 });
    await page.click('button:has-text("Scan Project")');

    // 8. Wait for dialog
    console.log("[e2e] Waiting for scan dialog...");
    await page.waitForSelector("#mdoc_dir", { timeout: 5000 });
    await delay(500);

    // 9. Fill paths
    console.log(`[e2e] Filling mdoc_dir: ${TEST_MDOC}`);
    await page.fill("#mdoc_dir", TEST_MDOC);
    console.log(`[e2e] Filling image_dir: ${TEST_MRC}`);
    await page.fill("#image_dir", TEST_MRC);
    await page.fill("#png_dir", `${PROJECT_ROOT}/test/png_e2e`);

    // 10. Click Scan button
    console.log("[e2e] Clicking Scan button...");
    await page.click('button:has-text("Scan"):not(:has-text("Project"))');

    // 11. Wait for scan to complete - look for tilt series headings
    console.log("[e2e] Waiting for scan results...");
    try {
      await page.waitForSelector("h2:has-text('Position_1_4')", { timeout: 30000 });
      console.log("[e2e] ✅ Position_1_4 appeared");
    } catch {
      // Take screenshot for debugging
      await page.screenshot({ path: "/tmp/TomoCurator-e2e-scan-fail.png", fullPage: true });
      const text = await page.textContent("body");
      console.log(`[e2e] Page body text: ${text?.substring(0, 500)}`);
      throw new Error("Position_1_4 did not appear after scan");
    }

    await delay(2000); // let thumbnails start loading

    // 12. Count all <img> elements (including SVG placeholders and real previews)
    const images = page.locator("img");
    const imgCount = await images.count();
    console.log(`[e2e] Total <img> elements: ${imgCount}`);

    // 13. Wait for real previews (blob: URLs from MRC→WebP pipeline)
    //     Position_1_4 has 12 matching .mrc files in test/mrc/,
    //     so at least 12 frames should show real preview images.
    let realImages = 0;
    let hasSvgPlaceholder = false;
    for (let attempt = 0; attempt < 15 && (realImages < 12 || !hasSvgPlaceholder); attempt++) {
      realImages = 0;
      hasSvgPlaceholder = false;
      for (let i = 0; i < imgCount; i++) {
        const src = await images.nth(i).getAttribute("src");
        if (src) {
          if (src.startsWith("blob:")) realImages++;
          if (src.startsWith("data:image/svg+xml")) hasSvgPlaceholder = true;
        }
      }
      if (realImages < 12 || !hasSvgPlaceholder) {
        console.log(`[e2e] Waiting for previews... (attempt ${attempt + 1}/15: ${realImages} real, SVG placeholders: ${hasSvgPlaceholder})`);
        await delay(2000);
      }
    }

    console.log(`[e2e] MRC-derived WebP thumbnails: ${realImages} (expected >= 12)`);
    console.log(`[e2e] SVG placeholders present for unmatched frames: ${hasSvgPlaceholder}`);

    // Assertions
    if (realImages < 12) {
      await page.screenshot({ path: "/tmp/TomoCurator-e2e-too-few-previews.png", fullPage: true });
      throw new Error(
        `Expected at least 12 real previews from MRC files, but only ${realImages} found`
      );
    }

    // 14. Verify preview API directly — confirm MRC→WebP encoding works
    const previewRes = await fetch(
      `http://localhost:${BACKEND_PORT}/api/preview/Position_1_13/6?bin=8&format=webp`,
    );
    if (previewRes.ok) {
      const blob = await previewRes.blob();
      console.log(`[e2e] ✅ Preview API: HTTP 200, ${blob.size} bytes (from MRC Position_1_13 frame 6)`);
      if (blob.size < 100) {
        throw new Error(`Preview too small (${blob.size} bytes), likely corrupt`);
      }
    } else {
      throw new Error(`Preview API returned ${previewRes.status}`);
    }

    console.log("[e2e] ✅ ALL E2E TESTS PASSED");
  } finally {
    // Cleanup
    if (browser) await browser.close();
    fe.kill();
    be.kill();
    console.log("[e2e] Cleanup done");
  }
}

if (import.meta.main) {
  await main();
}
