import { platformEmailConfigured } from "@wos/core";
import { emailVerificationRequired } from "@/server/auth";
import { redirectIfSignedIn } from "@/server/redirect-if-signed-in";
import { supportEmail } from "@/server/support";
import { AuthForm } from "../auth-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sign in" };

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  await redirectIfSignedIn((await searchParams).next);
  return <AuthForm mode="sign-in" requireVerification={emailVerificationRequired()} emailConfigured={platformEmailConfigured()} supportEmail={supportEmail()} />;
}
