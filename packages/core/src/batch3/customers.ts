import { randomUUID } from "node:crypto";
import type { Tx } from "@wos/db";
import { normalizePhone } from "../speed/sms";
import { listJson, readJson, writeJson } from "./store";

/** One customer card shared by the receptionist, the desk, and the crew. */
export interface CustomerCard {
  v: 1;
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  vehicleOrJob: string | null;
  insurance: string | null;
  summary: string | null;
  transcriptSessionId: string | null;
  updatedAt: string;
}

const PREFIX = "b3cust:";

function parse(value: unknown): CustomerCard | null {
  if (!value || typeof value !== "object") return null;
  const row = value as CustomerCard;
  if (row.v !== 1 || typeof row.id !== "string" || typeof row.name !== "string") return null;
  return row;
}

export async function readCustomer(tx: Tx, tenantId: string, id: string): Promise<CustomerCard | null> {
  return readJson(tx, tenantId, PREFIX + id, parse);
}

export async function listCustomers(tx: Tx, tenantId: string): Promise<CustomerCard[]> {
  return listJson(tx, tenantId, PREFIX, parse, 200);
}

export async function findCustomer(
  tx: Tx,
  tenantId: string,
  by: { phone?: string | null; email?: string | null },
): Promise<CustomerCard | null> {
  const phone = by.phone ? normalizePhone(by.phone) : null;
  const email = by.email?.trim().toLowerCase() || null;
  if (!phone && !email) return null;
  const all = await listCustomers(tx, tenantId);
  return all.find((c) => (phone && c.phone === phone) || (email && c.email === email)) ?? null;
}

export interface CustomerPatch {
  name?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  vehicleOrJob?: string | null;
  insurance?: string | null;
  summary?: string | null;
  transcriptSessionId?: string | null;
}

export async function mergeCustomer(tx: Tx, tenantId: string, userId: string, patch: CustomerPatch, now = new Date()): Promise<CustomerCard> {
  const existing = await findCustomer(tx, tenantId, patch);
  const name = patch.name?.trim().slice(0, 120) || existing?.name || "Unknown caller";
  const card: CustomerCard = {
    v: 1,
    id: existing?.id ?? randomUUID(),
    name,
    phone: (patch.phone ? normalizePhone(patch.phone) : null) ?? existing?.phone ?? null,
    email: patch.email?.trim() ? patch.email.trim().toLowerCase().slice(0, 200) : existing?.email ?? null,
    address: patch.address?.trim() ? patch.address.trim().slice(0, 200) : existing?.address ?? null,
    vehicleOrJob: patch.vehicleOrJob?.trim() ? patch.vehicleOrJob.trim().slice(0, 160) : existing?.vehicleOrJob ?? null,
    insurance: patch.insurance?.trim() ? patch.insurance.trim().slice(0, 160) : existing?.insurance ?? null,
    summary: patch.summary?.trim() ? patch.summary.trim().slice(0, 500) : existing?.summary ?? null,
    transcriptSessionId: patch.transcriptSessionId ?? existing?.transcriptSessionId ?? null,
    updatedAt: now.toISOString(),
  };
  await writeJson(tx, tenantId, PREFIX + card.id, card, userId);
  return card;
}
