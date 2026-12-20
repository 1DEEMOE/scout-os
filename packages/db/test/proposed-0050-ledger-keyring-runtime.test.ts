import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ledgerDecision, resetContactKeyring, txLedgerPort, writeKey } from "../../core/src/compliance/ledger-adapter";
import { loadSignalKeyrings } from "../../core/src/signals/gateway/keyring-config";
import { logger } from "../../core/src/logger";
import { statements } from "./proposed-sql";
import { beginScratchRun, labelScratchDb } from "./scratch-safety";

/**
 * Runtime keyring wiring against the REAL proposed 0050 ledger, executed in a disposable database cloned from wos_test and dropped at the end.
 * The keyring is never injected: it is read from WOS_SIGNAL_KEYRING_CONTACT exactly as the web process and the worker do on Render, and the
 * production txLedgerPort runs as the real restricted application role (app_user).
 */
const urlFor = (db: string, user?: string, pw?: string) => { const b = new URL(process.env.DATABASE_URL_ADMIN ?? "postgres://postgres@127.0.0.1:5432/postgres"); b.pathname = `/${db}`; if (user) { b.username = user; b.password = pw ?? ""; } return b.toString(); };
const pwOf = (envName: string, fallback: string) => { try { return decodeURIComponent(new URL(process.env[envName] ?? "").password) || fallback; } catch { return fallback; } };
const OWNER_PW = pwOf("DATABASE_URL_OWNER", "owner_dev_pw"), APP_PW = pwOf("DATABASE_URL", "app_dev_pw");
const b64 = () => randomBytes(32).toString("base64");
const ringJson = () => JSON.stringify({ active: 1, keys: { 1: b64() } });
const PHONE = "+12025550123", OTHER = "+12025550199";
const COLS = "tenant_id, channel, scope, entry_kind, purpose_scope, contact_key, contact_key_version, source, independent_evidence, evidence_ref, idempotency_key";

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); resetContactKeyring(); });

describe("proposed 0050 ledger with the keyring loaded from configuration (runtime wiring)", () => {
  it("allows clean sends, blocks suppressed ones, and fails closed on missing config, unreadable or tampered ledger data", async () => {
    const db = `wos_scratch_0049_${randomUUID().slice(0, 8)}`;
    const root = new pg.Client({ connectionString: urlFor("postgres") });
    await root.connect();
    const clients: pg.Client[] = [];
    try {
      await beginScratchRun(root, urlFor("postgres"), db);
      let created = false;
      for (let i = 0; i < 10 && !created; i++) {
        try { await root.query(`CREATE DATABASE ${db} OWNER wos_owner TEMPLATE wos_test`); created = true; await labelScratchDb(root, db); }
        catch (e) { if (!/being accessed by other users/.test((e as Error).message)) throw e; await new Promise((r) => setTimeout(r, 500)); }
      }
      expect(created).toBe(true);
      const connect = async (user: string | undefined, pw?: string) => { const c = new pg.Client({ connectionString: urlFor(db, user, pw) }); await c.connect(); clients.push(c); return c; };
      const admin = await connect(undefined);
      const tenant = randomUUID();
      await admin.query("INSERT INTO organizations (id, name) VALUES ($1, 'ledger-keyring')", [tenant]);
      const owner = await connect("wos_owner", OWNER_PW);
      await owner.query("BEGIN");
      for (const s of statements("0050_communication_ledger.sql")) await owner.query(s);
      await owner.query("COMMIT");
      const app = await connect("app_user", APP_PW);
      await app.query("SELECT set_config('app.tenant_id', $1, false)", [tenant]);
      const port = txLedgerPort(drizzle(app) as never, tenant);
      expect(await port.adopted()).toBe(true);
      const errorSpy = vi.spyOn(logger, "error").mockImplementation(() => undefined as never);

      // 1. Missing configuration: refused, with an explicit logged configuration error.
      vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", "");
      expect(await ledgerDecision(port, tenant, "sms", PHONE, false)).toEqual({ blocked: true, reason: "ledger_unreadable", conflict: false, detail: "keyring_unconfigured" });
      expect(errorSpy).toHaveBeenCalledWith({ variable: "WOS_SIGNAL_KEYRING_CONTACT", code: "missing_secret" }, expect.stringMatching(/config error/));

      // 2. Configured: a clean recipient is allowed (this was refused for every recipient before the fix).
      const contact = ringJson();
      vi.stubEnv("WOS_SIGNAL_KEYRING_CONTACT", contact);
      resetContactKeyring();
      expect(await ledgerDecision(port, tenant, "sms", PHONE, false)).toEqual({ blocked: false, reason: "clear", conflict: false });
      expect(await ledgerDecision(port, tenant, "email", "pat@example.com", false)).toEqual({ blocked: false, reason: "clear", conflict: false });

      // 3. A STOP recorded under the signal gateway's contact keyring (same variable) blocks that number on sms and voice, and only that number.
      const gatewayRing = loadSignalKeyrings({ WOS_SIGNAL_KEYRING_CONTACT: contact, WOS_SIGNAL_KEYRING_REPLAY: ringJson(), WOS_SIGNAL_KEYRING_ENDPOINT: ringJson() }).contact;
      const k = writeKey(gatewayRing, tenant, "sms", PHONE);
      await app.query(`INSERT INTO communication_ledger (${COLS}) VALUES ($1,'sms','phone_sms_voice','suppress','all',$2,$3,'stop_keyword',false,null,$4)`, [tenant, k.hmac, k.version, `stop-${randomUUID()}`]);
      expect(await ledgerDecision(port, tenant, "sms", PHONE, false)).toMatchObject({ blocked: true, reason: "ledger_suppressed" });
      expect(await ledgerDecision(port, tenant, "voice", PHONE, false)).toMatchObject({ blocked: true, reason: "ledger_suppressed" });
      expect(await ledgerDecision(port, tenant, "sms", OTHER, false)).toEqual({ blocked: false, reason: "clear", conflict: false });

      // 4. Unreadable: the application role loses access to the state function.
      await owner.query("REVOKE EXECUTE ON FUNCTION comm_effective_state(uuid, text, text[], text) FROM app_user");
      expect(await ledgerDecision(port, tenant, "sms", OTHER, false)).toMatchObject({ blocked: true, reason: "ledger_unreadable" });
      await owner.query("GRANT EXECUTE ON FUNCTION comm_effective_state(uuid, text, text[], text) TO app_user");

      // 5. Tampered: the state function answers something outside the contract. Unreadable, never "clear".
      await owner.query("CREATE OR REPLACE FUNCTION comm_effective_state(p_tenant uuid, p_channel text, p_keys text[], p_purpose text DEFAULT NULL) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'cleared'::text $$");
      expect(await ledgerDecision(port, tenant, "sms", OTHER, false)).toEqual({ blocked: true, reason: "ledger_unreadable", conflict: false, detail: "unexpected_state" });
      await owner.query("CREATE OR REPLACE FUNCTION comm_effective_state(p_tenant uuid, p_channel text, p_keys text[], p_purpose text DEFAULT NULL) RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULL::text $$");
      expect(await ledgerDecision(port, tenant, "sms", OTHER, false)).toEqual({ blocked: true, reason: "ledger_unreadable", conflict: false, detail: "unexpected_state" });
    } finally {
      for (const c of clients) await c.end().catch(() => undefined);
      await root.query(`DROP DATABASE IF EXISTS ${db}`);
      const left = await root.query("SELECT 1 FROM pg_database WHERE datname = $1", [db]);
      await root.end();
      expect(left.rowCount, "scratch database dropped").toBe(0);
    }
  }, 60_000);
});
