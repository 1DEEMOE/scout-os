/**
 * Benchmark CLI (Phase 1A).
 *
 *   export:  npx tsx scripts/benchmark.ts export --org <uuid> --cutoff <ISO> --out <dir> [--salt s] [--area "Fulton, Cobb, DeKalb (GA)"]
 *            Reads the org's Lead Engine opportunities (read-only), builds candidates from stored, observable facts,
 *            splits at the cutoff with duplicate and temporal guards, and writes blind-packet.json (for labellers,
 *            no scores) and engine-run.json (ranks and claims, kept away from labellers).
 *   score:   npx tsx scripts/benchmark.ts score --run <engine-run.json> --labels <labels-a.json,labels-b.json> [--out report.json]
 *            Scores labelled packets against the engine run. Never invents labels.
 *
 * Needs DATABASE_URL for export (app role; tenant-scoped by RLS). Writes files only; changes nothing in the database.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { listOpportunities } from "../src/index";
import { closePool } from "@wos/db";
import { assertNoLeakage, blindPacket, scoreBenchmark, splitCandidates, type BenchmarkCandidate, type BlindLabel, type LabellerAttestation, type RankedOutput } from "../src/eval/opportunity-benchmark";

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const must = (k: string) => { const v = opt(k); if (!v) { console.error(`missing --${k}`); process.exit(2); } return v; };

type Ev = { kind?: string; source?: string; place?: string; eventAt?: string; magnitude?: number | null; magnitudeUnit?: string | null };
const describe = (e: Ev) => [e.kind === "hail" && e.magnitude != null ? `Hail ${e.magnitude} in.` : e.kind === "wind" && e.magnitude != null ? `Wind ${e.magnitude} mph` : e.kind ?? "record", e.place ? `at ${e.place}` : "", e.eventAt ? `on ${e.eventAt.slice(0, 10)}` : "", e.source ? `(${e.source})` : ""].filter(Boolean).join(" ");

if (cmd === "export") {
  const orgId = must("org"), cutoff = must("cutoff"), out = must("out");
  const actorUserId = process.env.BENCHMARK_ACTOR_USER_ID ?? must("actor");
  const opps = await listOpportunities({ actorUserId, orgId, limit: 5000 });
  const candidates: (BenchmarkCandidate & { _rank: number; _claimedInArea: boolean; _discoveredAt: string })[] = opps
    .sort((a, b) => b.score - a.score)
    .map((o, i) => {
      const ev = ((o.explanation as { evidence?: Ev[] }).evidence ?? []);
      const observedAt = ev.map((e) => e.eventAt).filter((x): x is string => !!x).sort()[0] ?? new Date(o.createdAt).toISOString();
      return {
        id: o.id,
        dedupeKey: [o.prospect.name, o.prospect.address, o.prospect.city].map((x) => (x ?? "").toLowerCase().replace(/\W+/g, " ").trim()).join("|"),
        observedAt,
        name: o.prospect.name,
        location: { county: o.prospect.county, state: o.prospect.state, city: o.prospect.city },
        evidence: ev.map(describe),
        contactFields: { email: !!o.prospect.email, phone: !!o.prospect.phone, address: !!o.prospect.address },
        _rank: i + 1, _claimedInArea: true, _discoveredAt: new Date(o.createdAt).toISOString(),
      };
    });
  const strip = ({ _rank, _claimedInArea, _discoveredAt, ...c }: (typeof candidates)[number]) => c;
  const split = splitCandidates(candidates.map(strip), cutoff);
  assertNoLeakage(split, cutoff);
  const evalIds = new Set(split.eval.map((c) => c.id));
  const packet = blindPacket(split.eval, opt("salt") ?? String(Date.now()), opt("area") ?? "the business's service area");
  const run: RankedOutput[] = candidates.filter((c) => evalIds.has(c.id)).map((c) => ({ candidateId: c.id, rank: c._rank, claimedInArea: c._claimedInArea, hasEvidence: c.evidence.length > 0, discoveredAt: c._discoveredAt, costCents: null }));
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "blind-packet.json"), JSON.stringify(packet, null, 2));
  writeFileSync(path.join(out, "engine-run.json"), JSON.stringify({ cutoff, runStartedAt: new Date().toISOString(), ranked: run, duplicatesInEval: split.duplicatesInEval, evalSize: split.eval.length, removedForDuplicateLeakage: split.removedForDuplicateLeakage, observedAtById: Object.fromEntries(split.eval.map((c) => [c.id, c.observedAt])) }, null, 2));
  console.log(`dev=${split.dev.length} eval=${split.eval.length} removed(dup-leak)=${split.removedForDuplicateLeakage.length} dups-in-eval=${split.duplicatesInEval}. Give blind-packet.json to labellers; keep engine-run.json away from them.`);
  await closePool();
} else if (cmd === "score") {
  const run = JSON.parse(readFileSync(must("run"), "utf8")) as { runStartedAt: string; ranked: RankedOutput[]; duplicatesInEval: number; evalSize: number; observedAtById: Record<string, string> };
  const files = must("labels").split(",").map((f) => JSON.parse(readFileSync(f, "utf8")) as { attestation: LabellerAttestation; labels: BlindLabel[] });
  const report = scoreBenchmark({ ranked: run.ranked, labels: files.flatMap((f) => f.labels), attestations: files.map((f) => f.attestation), runStartedAt: run.runStartedAt, duplicatesInEval: run.duplicatesInEval, evalSize: run.evalSize, observedAtById: run.observedAtById });
  const text = JSON.stringify(report, null, 2);
  if (opt("out")) writeFileSync(opt("out")!, text);
  console.log(text);
} else {
  console.error("usage: benchmark.ts export|score ... (see the header comment)");
  process.exit(2);
}
