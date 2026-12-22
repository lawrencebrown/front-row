// Starts Chromium with this extension loaded. Google Chrome itself no longer
// accepts --load-extension, so this uses Playwright's Chromium builds.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { SHIPPED } from "../scripts/shipped.js";

export const ROOT = path.resolve(import.meta.dirname, "..");

function chromiumPath() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  if (fs.existsSync(chromium.executablePath())) return chromium.executablePath();
  // Any other version Playwright has already downloaded will do.
  const cache = path.join(os.homedir(), "Library/Caches/ms-playwright");
  const versions = fs.existsSync(cache) ? fs.readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)) : [];
  for (const version of versions.sort((a, b) => b.split("-")[1] - a.split("-")[1])) {
    const file = path.join(
      cache,
      version,
      "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
    );
    if (fs.existsSync(file)) return file;
  }
  throw new Error("No Chromium found. Run: npx playwright-core install chromium");
}

// Copies the files we publish somewhere temporary, with the given my-groups.json or none.
function copyWithGroups(groupsFile) {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "youtube-extension-"));
  for (const name of SHIPPED) {
    fs.cpSync(path.join(ROOT, name), path.join(copy, name), { recursive: true });
  }
  if (groupsFile) fs.copyFileSync(groupsFile, path.join(copy, "my-groups.json"));
  return copy;
}

// groupsFile: a my-groups.json to use, or null for none. Left out, the real folder is loaded.
export async function launch({ headless = true, profile = "", groupsFile, ...options } = {}) {
  const extension = groupsFile === undefined ? ROOT : copyWithGroups(groupsFile);
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: chromiumPath(),
    headless: false, // The old headless mode can't load extensions; --headless=new can.
    viewport: { width: 1440, height: 1000 },
    ...options,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      ...(headless ? ["--headless=new"] : []),
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--mute-audio",
    ],
  });
  // Declines optional cookies, which otherwise puts a consent page in front of YouTube.
  await context.addCookies([{ name: "SOCS", value: "CAI", domain: ".youtube.com", path: "/", secure: true }]);
  if (extension !== ROOT) context.on("close", () => fs.rmSync(extension, { recursive: true, force: true }));
  return context;
}
