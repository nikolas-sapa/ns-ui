// Copies the generated static API files into their alias locations. Workers
// Static Assets cannot serve a Next rewrite target without invoking the
// Worker, so the copy keeps high-traffic registry reads on free static assets.
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = join(ROOT, "public");
const R_DIR = join(PUBLIC, "r");
const INDEX = join(R_DIR, "registry.json");
const LLMS = join(PUBLIC, "llms.txt");
const V1 = join(PUBLIC, "v1");
const V1_R = join(V1, "r");

if (!existsSync(INDEX)) {
  throw new Error("public/r/registry.json not found — run after build-registry.ts");
}
if (!existsSync(LLMS)) {
  throw new Error("public/llms.txt not found — run after build-llms.ts");
}

rmSync(V1, { recursive: true, force: true });
mkdirSync(V1_R, { recursive: true });

copyFileSync(INDEX, join(PUBLIC, "registry.json"));
copyFileSync(INDEX, join(V1, "registry.json"));
copyFileSync(LLMS, join(V1, "llms.txt"));

for (const file of readdirSync(R_DIR)) {
  if (file.endsWith(".json")) copyFileSync(join(R_DIR, file), join(V1_R, file));
}
