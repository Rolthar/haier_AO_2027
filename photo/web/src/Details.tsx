import { useCallback, useState } from "react";
import { ApiError, api, type Config, type Session } from "./api.ts";
import { type EmailEntry, EmailField } from "./EmailField.tsx";

/**
 * "Your photo comes by email": the address is required. The Pi checks it (and suggests a fix
 * for a likely typo), the iPad reads it back in large type for the guest to confirm, and the
 * consent box must be ticked.
 */
export function Details({
  session,
  config,
  onSent,
}: {
  session: Session;
  config: Config;
  onSent: () => void;
}) {
  const take = session.take;
  const [entry, setEntry] = useState<EmailEntry>({ check: null, confirmed: false });
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onEmail = useCallback((next: EmailEntry) => setEntry(next), []);

  if (!take) return null;
  const check = entry.check;
  const canSend = check !== null && entry.confirmed && consent && !busy;

  const send = async () => {
    if (!check) return;
    setBusy(true);
    setError(null);
    try {
      await api.finish(take.photoId, check.email, entry.confirmed, consent);
      onSent();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  };

  const discard = async () => {
    if (!window.confirm("Delete this photo? It will not be sent.")) return;
    try {
      await api.discard(session.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="details">
      <section className="thumb">
        <img src={take.previewUrl} alt="The guest's framed shot" />
      </section>

      <section className="form">
        <h2>Your photo comes by email</h2>
        {session.minorInPhoto ? (
          <p className="note">
            A child is in this photo: the adult responsible for them types their own email.
          </p>
        ) : (
          <p className="note">Type your email address. We'll email you a link to your photo.</p>
        )}
        <EmailField placeholder="Email address" onChange={onEmail} />

        <label className="consent">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>{config.consentText}</span>
        </label>
        <p className="note small">
          We'll email you a link to your photo. Save the photo from that page to keep it.
        </p>

        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="secondary" onClick={discard}>
            Delete photo
          </button>
          <button type="button" className="primary big" disabled={!canSend} onClick={send}>
            Send my photo
          </button>
        </div>
      </section>
    </div>
  );
}
