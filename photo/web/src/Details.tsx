import { useEffect, useState } from "react";
import { ApiError, api, type Config, type PhoneCheck, type Session } from "./api.ts";

/**
 * "Get your photo by SMS": the mobile number is required. The Pi checks it, the iPad reads it
 * back in large type for the guest to confirm, and the consent box must be ticked.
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
  const [country, setCountry] = useState(config.defaultCountry);
  const [number, setNumber] = useState("");
  const [check, setCheck] = useState<PhoneCheck | null>(null);
  const [numberError, setNumberError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Check the number with the Pi as it is typed; the Pi is the authority.
  useEffect(() => {
    setCheck(null);
    setConfirmed(false);
    setNumberError(null);
    if (number.trim().length < 6) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api.checkPhone(number, country).then(
        (result) => !cancelled && setCheck(result),
        (e: unknown) => !cancelled && setNumberError(e instanceof Error ? e.message : String(e)),
      );
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [number, country]);

  if (!take) return null;
  const canSend = check !== null && confirmed && consent && !busy;

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.finish(take.photoId, number, country, confirmed, consent);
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
        <h2>Your photo comes by SMS</h2>
        {session.minorInPhoto ? (
          <p className="note">
            A child is in this photo: the adult responsible for them types their own number.
          </p>
        ) : (
          <p className="note">Type your mobile number. We'll text you a link to your photo.</p>
        )}
        <div className="phone-row">
          <select value={country} onChange={(e) => setCountry(e.target.value)} aria-label="Country">
            {config.countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.code} {c.dial}
              </option>
            ))}
          </select>
          <input
            type="tel"
            inputMode="tel"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Mobile number"
            value={number}
            onChange={(e) => setNumber(e.target.value)}
          />
        </div>
        {numberError && <p className="error">{numberError}</p>}
        {check && (
          <label className="readback">
            <span className="readback-number">{check.formatted}</span>
            <span>
              <input
                type="checkbox"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />{" "}
              Yes, this is my number
            </span>
          </label>
        )}

        <label className="consent">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>{config.consentText}</span>
        </label>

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
