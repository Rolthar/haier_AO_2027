import Link from "next/link";
import type { ReactNode } from "react";
import { hasRole } from "@/lib/admin/roles.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { AutoRefresh } from "./auto-refresh.tsx";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin · Haier Performance Lab" };

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const session = await requireAdmin("client");
  const ops = hasRole(session.role, "ops");
  const admin = hasRole(session.role, "admin");
  return (
    <div className="admin">
      <nav>
        <strong>Haier Performance Lab</strong>
        <Link href="/admin">Overview</Link>
        {ops && <Link href="/admin/photos">Photos &amp; email</Link>}
        <Link href="/admin/leads">Leads</Link>
        {ops && <Link href="/admin/devices">Devices</Link>}
        {admin && <Link href="/admin/users">Users</Link>}
        {admin && <Link href="/admin/audit">Audit log</Link>}
        <div className="who">
          {session.email}
          <br />
          Role: {session.role}
          {!session.devBypass && (
            <form method="post" action="/admin/logout">
              <button type="submit" className="quiet" style={{ color: "#fff" }}>
                Sign out
              </button>
            </form>
          )}
        </div>
      </nav>
      <main>
        {session.devBypass && (
          <div className="banner dev">
            DEV BYPASS: no login. Development only (NODE_ENV=development, ADMIN_DEV_BYPASS=1, no
            BETTER_AUTH_SECRET set).
          </div>
        )}
        <AutoRefresh seconds={15} />
        {children}
      </main>
    </div>
  );
}
