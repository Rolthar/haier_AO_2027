import { listAdminUsers } from "@/lib/admin/queries.ts";
import { requireAdmin } from "@/lib/admin/session.ts";
import { getAppContext } from "@/lib/context.ts";
import { disableUserAction } from "../../actions.ts";
import { when } from "../format.ts";
import { AddUserForm } from "./add-user-form.tsx";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const session = await requireAdmin("admin");
  const users = await listAdminUsers(getAppContext());
  return (
    <>
      <h1>Users</h1>
      <p className="muted">
        The admin allowlist. People sign in with a magic link to this email, then set up an
        authenticator app (MFA is required).
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Role</th>
              <th>Added</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.email}</td>
                <td>{u.role}</td>
                <td>{when(u.createdAt)}</td>
                <td>
                  {u.disabled ? (
                    <span className="pill failed">disabled</span>
                  ) : (
                    u.email !== session.email && (
                      <form action={disableUserAction}>
                        <input type="hidden" name="userId" value={u.id} />
                        <button type="submit" className="small danger">
                          Disable
                        </button>
                      </form>
                    )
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
