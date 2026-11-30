import { redirect } from "next/navigation";
import { checkAdminSession } from "@/lib/admin/session.ts";
import { LoginForm } from "./login-form.tsx";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin sign in" };

const REASONS: Record<string, string> = {
  not_allowed: "That account is not on the admin list, or it has been disabled.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const check = await checkAdminSession();
  if (check.ok) redirect("/admin");
  if (check.reason === "mfa") redirect("/admin/mfa");
  const { reason } = await searchParams;

  return (
    <div className="login">
      <h1>Haier Performance Lab admin</h1>
      {check.reason === "not_configured" ? (
        <p className="error">
          Admin sign-in is not configured. Set BETTER_AUTH_SECRET, or for local development only,
          NODE_ENV=development with ADMIN_DEV_BYPASS=1.
        </p>
      ) : (
        <>
          {reason && REASONS[reason] && <p className="error">{REASONS[reason]}</p>}
          <LoginForm />
        </>
      )}
    </div>
  );
}
