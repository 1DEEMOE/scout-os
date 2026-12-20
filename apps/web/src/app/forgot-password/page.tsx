import { platformEmailConfigured } from "@wos/core";
import { supportEmail } from "@/server/support";
import { ForgotPasswordForm } from "./form";

export const metadata = { title: "Reset your password" };
export const dynamic = "force-dynamic";

export default function ForgotPasswordPage() {
  return <ForgotPasswordForm emailConfigured={platformEmailConfigured()} supportEmail={supportEmail()} />;
}
