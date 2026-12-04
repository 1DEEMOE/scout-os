import { readFileSync } from "node:fs";
import path from "node:path";

/** Splits a proposed-migration file into statements, keeping $$ ... $$ bodies whole. */
export function statements(file: string): string[] {
  const raw = readFileSync(path.resolve(import.meta.dirname, "../proposed", file), "utf8").replace(/--[^\n]*/g, "");
  const out: string[] = [];
  let cur = "", inDollar = false;
  for (const part of raw.split(/(\$\$)/)) {
    if (part === "$$") { inDollar = !inDollar; cur += part; continue; }
    if (inDollar) { cur += part; continue; }
    const pieces = part.split(";");
    pieces.forEach((p, i) => { cur += p; if (i < pieces.length - 1) { if (cur.trim()) out.push(cur.trim()); cur = ""; } });
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
