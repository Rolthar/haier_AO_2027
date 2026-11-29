import { useEffect, useState } from "react";
import { ApiError, api, type Config, type PhoneCheck, type Session } from "./api.ts";

/**
 * "Get your photo": the QR code straight away, an optional mobile number (adults only) with a
 * large read-back, and the required consent tick. Done queues the photo for upload.
 */
export function Details({
  session,
  config,
  onDone,
}: {
  session: Session;
  config: Config;
  onDone: (sms: boolean) => void;
}) {
  const link = session.link;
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

  if (!link || !take) return null;
  const wantsSms = number.trim().length > 0;
  const canFinish = consent && !busy && (!wantsSms || (check !== null && confirmed));

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.finish(take.photoId, consent, wantsSms ? number : null, country);
      onDone(result.sms);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  };

  const discard = async () => {
    if (!window.confirm("Delete this photo? The QR code will stop working.")) return;
    try {
      await api.discard(session.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="details">
      <section className="qr">
        <img src={link.qrUrl} alt="QR code to download" />
        <p>Scan with your phone camera to get your photo.</p>
      </section>

      <section className="form">
        {session.adult ? (
          <>
            <h2>Or get a text with the link</h2>
            <div className="phone-row">
              <select
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                aria-label="Country"
              >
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
                placeholder="Mobile number (optional)"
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
                  This is my number
                </span>
              </label>
            )}
            {session.minorInPhoto && (
              <p className="note">
                A child is in this photo: use the number of the adult responsible for them.
              </p>
            )}
          </>
        ) : (
          <p className="note">Under 18s get their photo with the QR code. No number needed.</p>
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
          <button type="button" className="primary" disabled={!canFinish} onClick={finish}>
            {wantsSms ? "Send and finish" : "Done"}
          </button>
        </div>
      </section>
    </div>
  );
}
