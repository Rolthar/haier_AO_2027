"use client";

import { useActionState } from "react";
import { type ActionState, sendMagicLink } from "../actions.ts";

const initial: ActionState = { ok: false, message: null };

export function LoginForm() {
  const [state, action, pending] = useActionState(sendMagicLink, initial);
  return (
    <form action={action} className="stack">
      <label htmlFor="email">Work email</label>
      <input id="email" name="email" type="email" autoComplete="email" required />
      <button type="submit" disabled={pending}>
        {pending ? "Sending…" : "Email me a sign-in link"}
      </button>
      {state.message && <p className={state.ok ? "muted" : "error"}>{state.message}</p>}
      <p className="muted">After the link you will be asked for your authenticator app code.</p>
    </form>
  );
}
