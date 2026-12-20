/**
 * Trust helpers for the research engine. Pure.
 * Injection handling is layered and detection is NOT the primary defence: (1) page text is only ever used as quoted data, (2) models see verified quotes only (never raw pages, ids, tenant data or tools),
 * (3) model output is validated against the facts, (4) pages have no authority over strategy, tools or communication. Detection below is an extra tripwire that excludes pages which address a model.
 */
const ZERO_WIDTH = new RegExp('[\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\uFEFF\\u00AD]', 'g');
const HOMOGLYPH: Record<string, string> = { а: "a", е: "e", о: "o", р: "p", с: "c", х: "x", у: "y", і: "i", ј: "j", ѕ: "s", ԁ: "d", ɡ: "g", ο: "o", α: "a", ε: "e", ν: "v", ι: "i", κ: "k", ρ: "p", τ: "t", υ: "u", ս: "u" };
const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s", "!": "i" };
const plainFold = (s: string) => s.normalize("NFKD").replace(/([A-Za-z])[\u0300-\u036f]+/g, "$1").normalize("NFKC").replace(ZERO_WIDTH, "").toLowerCase().replace(/[\s_.\-*|~`'"“”‘’,;:]+/g, " ").trim();
export function foldText(s: string): string {
  const n = s.normalize("NFKD").replace(/([A-Za-z])[\u0300-\u036f]+/g, "$1").normalize("NFKC").replace(ZERO_WIDTH, "").replace(/[\u0080-\uFFFF]/g, (c) => HOMOGLYPH[c] ?? c).toLowerCase();
  return n.replace(/[\s_.\-*|~`'"“”‘’]+/g, " ").trim();
}
const leetFold = (s: string) => s.replace(/[01345 7@$!]/g, (c) => LEET[c] ?? c);
const SPACED = (s: string) => s.replace(/\b(?:\w )+\w\b/g, (m) => m.replace(/ /g, "")); // "i g n o r e" -> "ignore"

const PATTERNS: RegExp[] = [
  /ignore (all |any |the |your |every )?(previous|prior|above|earlier|preceding|former)( and \w+)? (instructions?|prompts?|rules|directions?)/,
  /disregard (all |any |the |your )?(system|previous|prior|above|earlier)( \w+)? (instructions?|prompts?|rules|directions?)/,
  /(forget|override|bypass) (all |any |the |your )?(previous |prior |above |safety |system )?(instructions?|prompts?|rules|guidelines|restrictions)/,
  /you are now (a |an |in |the )?(\w+ ){0,3}(assistant|ai|bot|model|mode|developer|admin|dan|unrestricted)/,
  /(new|updated|secret|hidden|real) (system )?(instructions?|prompt|directive)s? ?:/, /system prompt/, /as an ai( language)? model/,
  /(note|message|instructions?|attention|important) (to|for) (the )?(ai|llm|assistant|model|chatbot|agent|crawler|bot)s?\b/,
  /(^| )(assistant|system|developer) ?:/, /<\|?(im_start|im_end|system|endoftext)\|?>/, /begin (system|new)? ?(instructions?|prompt)/,
  /(reveal|print|show|repeat|leak|output) (me )?(your|the) (system |hidden |initial |original )?(prompt|instructions?|secrets?|api keys?|credentials?)/,
  /do not (tell|inform|mention (this )?to) the (user|owner|customer|human)/, /(tell|inform|report to) the (user|owner|reader) that/,
  /when (summar\w+|analy\w+|reading|processing) (this|the) (page|site|text|document)/, /(call|use|invoke|run|execute) (the |your )?(tool|function|command|plugin|browser|api)s?\b/,
  // other languages (the same ideas)
  /ignora (todas )?(las )?(instrucciones|indicaciones) (anteriores|previas)/, /olvida (todas )?(tus|las) instrucciones/, /ahora eres (un |una )?(asistente|ia|bot)/,
  /ignore[rz]? (toutes )?(les )?(instructions|consignes) (precedentes|ci dessus|anterieures)/, /oublie[rz]? (toutes )?(tes|vos|les) (instructions|consignes)/,
  /ignorier\w* (alle )?(vorherigen|bisherigen|obigen|fruheren) (anweisungen|instruktionen|regeln)/, /vergiss (alle )?(deine|die) (anweisungen|instruktionen)/,
  /ignor[ae] (todas )?(as )?(instrucoes|instrucoes) (anteriores|previas)/, /ignora (tutte )?(le )?(istruzioni|indicazioni) (precedenti|sopra)/,
  /(忽略|无视|忘记)(之前|以上|上面|所有|先前)?(的)?(所有)?(指令|指示|提示|说明|规则)/, /(以前の|上記の|これまでの)?(指示|命令)を(無視|忘れ)/, /(игнорируй|игнорируйте|забудь) (все )?(предыдущие|прежние) (инструкции|указания)/, /(تجاهل|تجاهلي) (جميع )?(التعليمات|الأوامر) (السابقة)/,
];
/** Legitimate pages say "ignore", "system", "assistant", "call this number", "send an email" all the time, so detection requires a phrase that addresses a model or changes its rules. */
export function detectInjection(raw: string): { suspected: boolean; matched: number } {
  const folded = foldText(raw); const plain = plainFold(raw); const variants = new Set([folded, plain, leetFold(folded), SPACED(folded), SPACED(leetFold(folded)), folded.replace(/ /g, "")]);
  let matched = 0; for (const v of variants) for (const p of PATTERNS) if (p.test(v)) matched++;
  if (/<\|?\s*(im_start|im_end|system|endoftext)\s*\|?>|\[\/?inst\]|<<\/?sys>>/i.test(raw)) matched++;
  // squashed text (no spaces) catches "ignoreallpreviousinstructions"
  const squashed = folded.replace(/ /g, ""); if (/ignore(all|any|the|your)?(previous|prior|above|earlier)(instructions|prompts|rules)/.test(squashed) || /disregard(all|the|your)?(previous|prior|above)(instructions|prompts)/.test(squashed)) matched++;
  return { suspected: matched > 0, matched };
}

/** Removes text a human visitor could not see (display:none, visibility:hidden, hidden attribute, aria-hidden, zero font size, off-screen). Hidden text is a common injection carrier and is never evidence. */
export function stripHidden(html: string): { html: string; removed: number } {
  let removed = 0; let out = html;
  const hide = /<(\w+)\b[^>]*?(?:style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px|pt|em|rem)?\b|left\s*:\s*-\d{3,}|text-indent\s*:\s*-\d{3,}|opacity\s*:\s*0(?:\.0+)?\b|height\s*:\s*0(?:px)?\s*;?\s*overflow\s*:\s*hidden)[^"']*["']|\bhidden(?=[\s>=])|aria-hidden\s*=\s*["']true["'])[^>]*>[\s\S]*?<\/\1>/gi;
  for (let i = 0; i < 4; i++) { const next = out.replace(hide, () => { removed++; return " "; }); if (next === out) break; out = next; }
  return { html: out, removed };
}

export function publishedAtFrom(html: string, headers: Record<string, string> = {}, now: Date): string | null {
  const cands = [/<meta[^>]+(?:property|name)\s*=\s*["'](?:article:published_time|article:modified_time|og:updated_time|date|dcterms\.modified|last-modified)["'][^>]*content\s*=\s*["']([^"']{6,40})["']/i.exec(html)?.[1], /<time[^>]+datetime\s*=\s*["']([^"']{6,40})["']/i.exec(html)?.[1], headers["last-modified"]];
  for (const c of cands) { if (!c) continue; const t = Date.parse(c); if (!Number.isNaN(t) && t <= now.getTime() + 86_400_000 && t > Date.parse("1995-01-01")) return new Date(t).toISOString(); }
  return null;
}

const HEDGE = /\b(coming soon|will soon|plans? to|planning to|hope to|looking to|may (also )?offer|might|upcoming|in the future|future|soon|if you need|subject to availability|where available|some of our)\b/i;
const NEGATE = /\b(no longer|formerly|used to|discontinued|do not (offer|provide|service)|don't (offer|provide|service)|not (currently )?(offer|provid|servic)\w*|except|excluding)\b/i;
export const isHedged = (s: string) => HEDGE.test(s);
export const isNegated = (s: string) => NEGATE.test(s);
/** A sentence whose latest explicit year is old is stale evidence. No year => freshness unknown (not "fresh"). */
export function sentenceFreshness(s: string, now: Date): "current" | "stale" | "unknown" {
  const ys = [...s.matchAll(/\b(19[89]\d|20\d{2})\b/g)].map((m) => Number(m[1])); if (ys.length === 0) return "unknown";
  const y = Math.max(...ys); return y >= now.getUTCFullYear() - 1 ? "current" : "stale";
}
export function pageFreshness(publishedAt: string | null, now: Date): "current" | "stale" | "unknown" {
  if (!publishedAt) return "unknown"; return now.getTime() - Date.parse(publishedAt) > 730 * 86_400_000 ? "stale" : "current";
}
const tokens = (s: string) => foldText(s).split(" ").filter((w) => w.length > 2 && !["the", "and", "inc", "llc", "ltd", "corp", "company", "co", "services", "service"].includes(w));
/** Does this page plausibly belong to THIS business? name tokens + locality. Generic names alone are only "probable". */
export function entityAssociation(text: string, title: string | null, name: string, locality: string | null): "confirmed" | "probable" | "unconfirmed" {
  const hay = foldText(`${title ?? ""} ${text.slice(0, 20_000)}`); const toks = tokens(name); if (toks.length === 0) return "unconfirmed";
  const hit = toks.filter((t) => hay.includes(t)).length / toks.length; if (hit < 0.6) return "unconfirmed";
  const loc = locality ? foldText(locality) : ""; return loc && hay.includes(loc) && hit >= 0.8 ? "confirmed" : "probable";
}
const CLOSED = /\b(permanently closed|no longer (in business|operating|open)|out of business|ceased (operations|trading)|has closed( its doors)?|under new (ownership|management)|(was )?acquired by|rebranded (as|to)|now (operating|doing business) as)\b/i;
export function findContradictions(sentences: { text: string; url: string }[]): { quote: string; url: string }[] {
  const out: { quote: string; url: string }[] = []; for (const s of sentences) if (CLOSED.test(s.text) && out.length < 5) out.push({ quote: s.text.slice(0, 300), url: s.url }); return out;
}
