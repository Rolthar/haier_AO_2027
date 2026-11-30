import { listAdminUsers } from "@/lib/admin/queries.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { disableUserAction, resetTwoFactorAction } from "../../actions.ts";
import { when } from "../format.ts";
import { AddUserForm, SetPasswordForm } from "./add-user-form.tsx";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const session = await requireAdmin("admin");
  const users = await listAdminUsers(getAppContext());
  return (
    <>
      <h1>Users</h1>
      <p className="muted">
        The admin allowlist. People sign in with this email and their password, then set up an
        authenticator app on first sign-in (two-step sign in is required).
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Role</th>
              <th>Login</th>
              <th>Added</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.email}</td>
                <td>{u.role}</td>
                <td>
                  {!u.hasLogin ? (
                    <span className="muted">no password yet</span>
                  ) : u.twoFactorEnabled ? (
                    <span className="pill sent">two-step on</span>
                  ) : (
                    <span className="pill">two-step not set up</span>
                  )}
                </td>
                <td>{when(u.createdAt)}</td>
                <td>
                  {u.disabled ? (
                    <span className="pill failed">disabled</span>
                  ) : (
                    <div className="stack">
                      {u.hasLogin && <SetPasswordForm email={u.email} />}
                      {u.hasLogin && u.twoFactorEnabled && (
                        <form action={resetTwoFactorAction}>
                          <input type="hidden" name="email" value={u.email} />
                          <button type="submit" className="small secondary">
                            Reset two-step (lost phone)
                          </button>
                        </form>
                      )}
                      {u.email !== session.email && (
                        <form action={disableUserAction}>
                          <input type="hidden" name="userId" value={u.id} />
                          <button type="submit" className="small danger">
                            Disable
                          </button>
                        </form>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2>Add or change a user</h2>
      <AddUserForm />
    </>
  );
}
