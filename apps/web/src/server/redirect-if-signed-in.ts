import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { safeNext } from "@/lib/auth-messages";
import { getSessionUserId } from "./auth";

/**
 * For /sign-in and /sign-up: a signed-in visitor goes straight on to `next`
 * (or /orgs). An opened verification link lands on /sign-in?next=..., so this
 * is also what carries a newly confirmed user into the app.
 */
export async function redirectIfSignedIn(next: string | undefined): Promise<void> {
  let userId: string | null = null;
  try {
    userId = await getSessionUserId(await headers());
  } catch {
    // The form still renders if the session store is unreachable.
  }
  if (userId) redirect(safeNext(next) ?? "/orgs");
}
