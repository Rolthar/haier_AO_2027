import { useEffect, useState } from "react";
import { api, type EmailCheck } from "./api.ts";

/** What the guest has typed and confirmed so far. `check` is null until the Pi accepts it. */
export interface EmailEntry {
  check: EmailCheck | null;
  confirmed: boolean;
}

/**
 * One email input, checked with the Pi as it is typed (the Pi is the authority), then read back
 * in large type for the guest to confirm. A likely typo of a common domain gets a "Did you
 * mean …?" button that replaces what was typed.
 */
export function EmailField({
  placeholder,
  onChange,
}: {
  placeholder: string;
  onChange: (entry: EmailEntry) => void;
}) {
  const [text, setText] = useState("");
  const [check, setCheck] = useState<EmailCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    setCheck(null);
    setConfirmed(false);
    setError(null);
    const typed = text.trim();
    // Wait for something that could be an address before asking the Pi.
    if (!/@.+\..+/.test(typed)) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api.checkEmail(typed).then(
        (result) => !cancelled && setCheck(result),
        (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)),
      );
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [text]);

  useEffect(() => {
    onChange({ check, confirmed: check !== null && confirmed });
  }, [check, confirmed, onChange]);

  return (
    <div className="email-field">
      <input
        type="email"
        inputMode="email"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder={placeholder}
        aria-label="Email address"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {error && <p className="error">{error}</p>}
      {check?.suggestion && (
        <button
          type="button"
          className="suggestion"
          onClick={() => setText(check.suggestion ?? text)}
        >
          Did you mean <b>{check.suggestion}</b>?
        </button>
      )}
      {check && (
        <label className="readback">
          <span className="readback-email">{check.email}</span>
          <span className="readback-confirm">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{" "}
            Yes, this is my email
          </span>
        </label>
      )}
    </div>
  );
}
