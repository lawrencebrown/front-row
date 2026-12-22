// Opens a visible Chromium with the extension loaded, for trying things by hand.
import { launch } from "./launch.js";

const context = await launch({ headless: false, viewport: null });
const page = context.pages()[0];
await page.goto("https://www.youtube.com/feed/subscriptions");
await new Promise((resolve) => context.on("close", resolve));
