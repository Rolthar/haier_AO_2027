import { redirect } from "next/navigation";
import { checkAdminSession } from "@/lib/admin/session.ts";
import { MfaSetupForm, MfaVerifyForm } from "./mfa-form.tsx";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin two-step sign in" };

/**
 * TOTP two-factor, required for /admin:
 * - `?step=verify`: the password was right and two-factor is on; enter the code.
 * - otherwise: a first sign-in (two-factor not set up yet); enrol an authenticator app.
 */
export default async function MfaPage({
  searchParams,
}: {
  searchParams: Promise<{ step?: string }>;
}) {
  const check = await checkAdminSession();
  if (check.ok) redirect("/admin");
  const { step } = await searchParams;
  if (step === "verify") {
    return (
      <div className="login">
        <h1>Two-step sign in</h1>
        <MfaVerifyForm />
      </div>
    );
  }
  if (check.reason !== "mfa") redirect(`/admin/login?reason=${check.reason}`);
  return (
    <div className="login">
      <h1>Set up two-step sign in</h1>
      <MfaSetupForm />
    </div>
  );
}
