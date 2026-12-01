"use client";

import { useActionState } from "react";
import { type ActionState, addUserAction, setPasswordAction } from "../../actions.ts";

const initial: ActionState = { ok: false, message: null };

export function AddUserForm() {
  const [state, action, pending] = useActionState(addUserAction, initial);
  return (
    <form action={action} className="stack">
      <input name="email" type="email" placeholder="name@example.com" required aria-label="Email" />
      <select name="role" defaultValue="client" aria-label="Role">
        <option value="client">client (Haier): counts and marketing leads</option>
        <option value="ops">ops (on site): plus photos, email delivery and devices</option>
        <option value="admin">admin: plus users, device tokens, deletion, audit</option>
      </select>
      <input
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={12}
        placeholder="Starting password (12+ characters; new users only)"
        aria-label="Starting password"
      />
      <button type="submit" disabled={pending}>
        Save user
      </button>
      {state.message && <p className={state.ok ? "muted" : "error"}>{state.message}</p>}
      <p className="muted">
        Give the starting password to the person directly (in person or by phone, never in the same
        email). They set up an authenticator app on their first sign-in.
      </p>
    </form>
  );
}

/** Sets a new password for someone who forgot theirs. Signs them out everywhere. */
export function SetPasswordForm({ email }: { email: string }) {
  const [state, action, pending] = useActionState(setPasswordAction, initial);
  return (
    <form action={action} className="inline-form">
      <input type="hidden" name="email" value={email} />
      <input
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={12}
        required
        placeholder="New password"
        aria-label={`New password for ${email}`}
      />
      <button type="submit" className="small secondary" disabled={pending}>
        Set password
      </button>
      {state.message && <span className={state.ok ? "muted" : "error"}>{state.message}</span>}
    </form>
  );
}
