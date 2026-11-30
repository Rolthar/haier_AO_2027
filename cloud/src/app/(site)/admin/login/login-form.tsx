"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { authClient } from "../auth-client.ts";

/**
 * Email and password. With two-factor on, Better Auth asks for the code next (/admin/mfa); on a
 * first sign-in the admin sets up their authenticator app there.
 */
export function LoginForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    const { data, error: signInError } = await authClient.signIn.email({
      email: String(form.get("email") ?? "").trim(),
      password: String(form.get("password") ?? ""),
    });
    setPending(false);
    if (signInError) {
      setError(
        signInError.status === 429
          ? "Too many attempts. Wait a minute and try again."
          : "That email and password don't match an admin account.",
      );
      return;
    }
    const needsCode = Boolean((data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect);
    router.replace(needsCode ? "/admin/mfa?step=verify" : "/admin/mfa");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="stack">
      <label htmlFor="email">Work email</label>
      <input id="email" name="email" type="email" autoComplete="username" required />
      <label htmlFor="password">Password</label>
      <input
        id="password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
      />
      <button type="submit" disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </button>
      {error && <p className="error">{error}</p>}
      <p className="muted">
        Then you'll be asked for the code from your authenticator app. Forgotten your password or
        lost your phone? Ask a Rootech admin to reset it.
      </p>
    </form>
  );
}
