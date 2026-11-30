"use client";

import { useActionState } from "react";
import { type ActionState, addUserAction } from "../../actions.ts";

const initial: ActionState = { ok: false, message: null };

export function AddUserForm() {
  const [state, action, pending] = useActionState(addUserAction, initial);
  return (
    <form action={action} className="stack">
      <input name="email" type="email" placeholder="name@example.com" required aria-label="Email" />
      <select name="role" defaultValue="client" aria-label="Role">
        <option value="client">client (Haier): counts and leads</option>
        <option value="ops">ops (on site): plus photos, SMS and devices</option>
        <option value="admin">admin: plus users, device tokens, deletion, audit</option>
      </select>
      <button type="submit" disabled={pending}>
        Save user
      </button>
      {state.message && <p className={state.ok ? "muted" : "error"}>{state.message}</p>}
    </form>
  );
}
