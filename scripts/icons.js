// Draws icons/icon.svg at the sizes Chrome asks for: npm run icons
import fs from "node:fs";
import path from "node:path";
import { launch, ROOT } from "../test/launch.js";

const folder = path.join(ROOT, "icons");
const svg = fs.readFileSync(path.join(folder, "icon.svg"), "utf8");
const context = await launch({ groupsFile: null });
const page = context.pages()[0];
for (const size of [16, 32, 48, 128]) {
  await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  await page.screenshot({ path: path.join(folder, `${size}.png`), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}
await context.close();
