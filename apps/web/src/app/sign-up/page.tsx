import { platformEmailConfigured } from "@wos/core";
import { emailVerificationRequired } from "@/server/auth";
import { supportEmail } from "@/server/support";
import { AuthForm } from "../auth-form";
import { redirectIfSignedIn } from "@/server/redirect-if-signed-in";

export const dynamic = "force-dynamic";
export const metadata = { title: "Create your account" };

export default async function SignUpPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  await redirectIfSignedIn((await searchParams).next);
  return <AuthForm mode="sign-up" requireVerification={emailVerificationRequired()} emailConfigured={platformEmailConfigured()} supportEmail={supportEmail()} />;
}
