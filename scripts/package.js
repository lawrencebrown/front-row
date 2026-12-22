// Builds the zip for the Chrome Web Store: npm run package
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SHIPPED } from "./shipped.js";

const root = path.resolve(import.meta.dirname, "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const zip = path.join(root, "dist", `front-row-${version}.zip`);

fs.mkdirSync(path.dirname(zip), { recursive: true });
fs.rmSync(zip, { force: true }); // zip would otherwise add to the old file
execFileSync("zip", ["-rqX", zip, ...SHIPPED, "-x", "*.DS_Store"], { cwd: root });

const files = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).trim().split("\n");
const unexpected = files.filter((file) => !SHIPPED.some((item) => file === item || file.startsWith(`${item}/`)));
if (unexpected.length || files.some((file) => file.endsWith("my-groups.json"))) {
  fs.rmSync(zip);
  throw new Error(`Not packaged. These files should not be published: ${unexpected.join(", ") || "my-groups.json"}`);
}
console.log(`${path.relative(root, zip)}\n${files.filter((file) => !file.endsWith("/")).map((file) => `  ${file}`).join("\n")}`);
