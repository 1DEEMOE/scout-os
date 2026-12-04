// Usage (from apps/web): node scripts/render-icons.mjs public/icons
/* global process */
//
// Copies the approved Nodwright "The Signal" icons. It does not redraw the
// mark. The source files are the brand-kit PNGs in public/brand.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const brand = join(dirname(fileURLToPath(import.meta.url)), "../public/brand");
const out = process.argv[2];
if (!out) throw new Error("pass the output directory, for example public/icons");
mkdirSync(out, { recursive: true });
const files = [
  ["icon-192.png", "icon-192.png"],
  ["icon-512.png", "icon-512.png"],
  ["icon-512.png", "maskable-512.png"],
  ["apple-touch-icon.png", "apple-touch-icon.png"],
];
for (const [from, to] of files) copyFileSync(join(brand, from), join(out, to));
