import { redirect } from "next/navigation";
import { checkAdminSession } from "@/lib/admin/session.ts";
import { LoginForm } from "./login-form.tsx";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin sign in" };

const REASONS: Record<string, string> = {
  not_allowed: "That account is not on the admin list.",
  link: "That sign-in link has expired. Ask for a new one.",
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
          Admin sign-in is not configured. Set NEXT_PUBLIC_SUPABASE_URL and
          NEXT_PUBLIC_SUPABASE_ANON_KEY, or for local development only, NODE_ENV=development with
          ADMIN_DEV_BYPASS=1.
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
