import { redirect } from "next/navigation";
import { checkAdminSession } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { MfaForm } from "./mfa-form.tsx";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin MFA" };

/** TOTP MFA: enrol on first sign-in, then a code every time, to reach aal2. */
export default async function MfaPage() {
  const check = await checkAdminSession();
  if (check.ok) redirect("/admin");
  if (check.reason !== "mfa") redirect(`/admin/login?reason=${check.reason}`);
  const { config } = getAppContext();
  return (
    <div className="login">
      <h1>Two-step sign in</h1>
      <MfaForm supabaseUrl={config.supabaseUrl ?? ""} anonKey={config.supabaseAnonKey ?? ""} />
    </div>
  );
}
