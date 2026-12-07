import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { closePool, withTenant } from "@wos/db";

/**
 * SYNTHETIC populated Autopilot state for the Scout test workspace: one approved category, drafts in every status, and recorded activity.
 * Contacts use the reserved ".example" domain; no provider is involved and nothing is sent. Every business name says "(synthetic)".
 * Run after radar-seed.ts. `--cleanup` removes exactly these rows (admin role, triggers off for one transaction, disposable e2e database only)
 * and puts the settings back to their defaults.
 */
const seed = JSON.parse(readFileSync(path.resolve(import.meta.dirname, ".seed.json"), "utf8")) as { scoutOrgId: string };
const admin = process.env.E2E_ADMIN_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/wos_e2e";
if (!/\/wos_e2e(\?|$)/.test(admin)) throw new Error("refusing to write fixtures anywhere but the disposable e2e database");
const cleanup = process.argv.includes("--cleanup");

if (cleanup) {
  execFileSync("psql", [admin, "-v", "ON_ERROR_STOP=1", "-c", `BEGIN; SET LOCAL session_replication_role = replica;
    DELETE FROM autopilot_mock_sends WHERE draft_id IN (SELECT id FROM autopilot_drafts WHERE prepared_by = 'fixture');
    DELETE FROM autopilot_events WHERE actor = 'fixture';
    DELETE FROM autopilot_drafts WHERE prepared_by = 'fixture';
    UPDATE autopilot_settings SET research_automation = false, message_preparation = false, communication_execution = false, followup_automation = false, approved_categories = '{}' WHERE tenant_id = '${seed.scoutOrgId}';
    COMMIT;`], { stdio: "pipe" });
  console.log("autopilot fixture removed");
} else {
  await withTenant(seed.scoutOrgId, async (tx) => {
    if ((await tx.raw.query("SELECT 1 FROM autopilot_drafts WHERE prepared_by = 'fixture' LIMIT 1")).rows.length) return;
    await tx.raw.query("INSERT INTO autopilot_settings (tenant_id) VALUES (current_setting('app.tenant_id')::uuid) ON CONFLICT DO NOTHING");
    await tx.raw.query("UPDATE autopilot_settings SET research_automation = true, message_preparation = true, communication_execution = true, approved_categories = ARRAY['taxi_service']");
    const ents = (await tx.raw.query("SELECT id, name FROM discovered_entities WHERE decision = 'accepted'")).rows as { id: string; name: string }[];
    const id = (n: string) => ents.find((e) => e.name.startsWith(n))!.id;
    const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
    let k = 0;
    const draft = async (biz: string, kind: string, status: string, subject: string, body: string, opts: { recipient?: string | null; reason?: string; decidedDaysAgo?: number; preparedDaysAgo?: number } = {}) => {
      k += 1;
      const hash = String(k).padStart(64, "0").replace(/0/g, "a");
      const r = await tx.raw.query("INSERT INTO autopilot_drafts (tenant_id, entity_id, kind, recipient, subject, body, evidence, basis_hash, composer, status, status_reason, prepared_by, decided_by, decided_at, prepared_at) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, $7, 'template (no AI)', $8, $9, 'fixture', $10, $11, $12) RETURNING id", [id(biz), kind, opts.recipient === undefined ? `hello@${biz.split(" ")[0]!.toLowerCase()}.example` : opts.recipient, subject, body, JSON.stringify([{ quote: "We run airport and corporate transfers across metro Atlanta (synthetic page text).", url: `https://${biz.split(" ")[0]!.toLowerCase()}.example/services` }]), hash, status, opts.reason ?? null, opts.decidedDaysAgo === undefined ? null : "fixture", opts.decidedDaysAgo === undefined ? null : day(opts.decidedDaysAgo), day(opts.preparedDaysAgo ?? 1)]);
      return String(r.rows[0]!.id);
    };
    const body = (biz: string) => `Hello ${biz},\n\nWe replace and repair windshields at your location, and we noticed you run a commercial fleet. If it would help to have one vendor handle glass for all your vehicles, I can send a short outline of how that works.\n\nThis is SYNTHETIC fixture text.`;
    const waiting = await draft("Peachtree", "introduction", "prepared", "Fleet glass service for Peachtree Cab Co (synthetic)", body("Peachtree Cab Co (synthetic)"), { preparedDaysAgo: 0 });
    const approved = await draft("Midtown", "introduction", "approved", "Fleet glass service for Midtown Courier Group (synthetic)", body("Midtown Courier Group (synthetic)"), { decidedDaysAgo: 2, preparedDaysAgo: 3 });
    const lapsed = await draft("Metro", "introduction", "approved", "Fleet glass service for Metro Auto Sales (synthetic)", body("Metro Auto Sales (synthetic)"), { decidedDaysAgo: 9, preparedDaysAgo: 10 });
    const sent = await draft("Fulton", "introduction", "sent_mock", "Fleet glass service for Fulton Car Rental (synthetic)", body("Fulton Car Rental (synthetic)"), { decidedDaysAgo: 4, preparedDaysAgo: 5, reason: "Handed to the test provider. Nothing reached the business." });
    const blocked = await draft("Peachtree", "follow_up", "blocked", "Following up: fleet glass service for Peachtree Cab Co (synthetic)", body("Peachtree Cab Co (synthetic)"), { decidedDaysAgo: 1, preparedDaysAgo: 2, reason: "Blocked at send time: this business is on your do-not-contact list." });
    await tx.raw.query("INSERT INTO autopilot_mock_sends (tenant_id, draft_id, to_hash) VALUES (current_setting('app.tenant_id')::uuid, $1, $2)", [sent, "b".repeat(64)]);
    const ev = (control: string, action: string, outcome: string, reason: string, biz: string | null, d: string | null, ago: number) => tx.raw.query("INSERT INTO autopilot_events (tenant_id, control, action, outcome, reason, entity_id, draft_id, actor, at) VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5, $6, 'fixture', $7)", [control, action, outcome, reason, biz ? id(biz) : null, d, day(ago)]);
    await ev("settings", "update", "performed", "You changed: communicationExecution", null, null, 6);
    await ev("research", "queue", "performed", "Queued research for 3 businesses in approved categories.", null, null, 5);
    await ev("message_preparation", "prepare", "performed", "Prepared an introduction from the business's own published words.", "Peachtree", waiting, 0.1);
    await ev("message_preparation", "prepare", "performed", "Prepared an introduction from the business's own published words.", "Midtown", approved, 3);
    await ev("communication", "send", "performed", "Handed to the test provider. Nothing reached the business.", "Fulton", sent, 4);
    await ev("communication", "send", "blocked", "This business is on your do-not-contact list, so nothing was sent.", "Peachtree", blocked, 1);
    await ev("communication", "send", "blocked", "The approval is older than 7 days, so it was not sent.", "Metro", lapsed, 0.5);
    await ev("message_preparation", "prepare", "skipped", "No customer category is approved for this business.", "Fulton", null, 7);
  });
  await closePool();
  console.log("autopilot fixture written");
}
