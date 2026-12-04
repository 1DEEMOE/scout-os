"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { AppError, createCheckout } from "@wos/core";
import { getSessionUserId } from "@/server/auth";

/**
 * Creates one Stripe Checkout session. A refresh of the pricing page does
 * not call this. Repeated submits share an idempotency key inside createCheckout.
 */
export async function startCheckout(formData: FormData): Promise<void> {
  const plan = String(formData.get("plan") ?? "");
  const orgId = String(formData.get("orgId") ?? "");
  const userId = await getSessionUserId(await headers());
  if (!userId) redirect(`/sign-up?next=${encodeURIComponent(`/pricing/start?plan=${plan}`)}`);
  const base = process.env.BETTER_AUTH_URL ?? `https://${(await headers()).get("host")}`;
  try {
    const { url } = await createCheckout({ actorUserId: userId, orgId, plan, returnUrl: `${base}/orgs/${orgId}/billing` });
    redirect(url);
  } catch (err) {
    if (err instanceof AppError) redirect(`/pricing/start?plan=${encodeURIComponent(plan)}&org=${encodeURIComponent(orgId)}&error=${encodeURIComponent(err.message)}`);
    throw err;
  }
}
