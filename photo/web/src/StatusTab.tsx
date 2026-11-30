import { useCallback, useEffect, useState } from "react";
import { ApiError, api, type Config, type Recent, type RecentPhoto } from "./api.ts";

/** The last hour's photos with masked numbers and their state, refreshed every 5 s. */
export function StatusTab({ config }: { config: Config }) {
  const [recent, setRecent] = useState<Recent | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRecent(await api.recent());
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(load, 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <div className="screen status">
      {loadError && <p className="error banner-error">{loadError}</p>}
      {recent?.banner && (
        <p className={`banner banner-${recent.banner.level}`}>{recent.banner.text}</p>
      )}
      {recent && recent.photos.length === 0 && <p className="note">No photos in the last hour.</p>}
      <ul className="photo-list">
        {recent?.photos.map((photo) => (
          <PhotoRow key={photo.photoId} photo={photo} config={config} onChanged={load} />
        ))}
      </ul>
      <p className="note">
        <a href="/status">Booth status page</a>
      </p>
    </div>
  );
}

function PhotoRow({
  photo,
  config,
  onChanged,
}: {
  photo: RecentPhoto;
  config: Config;
  onChanged: () => void;
}) {
  const [fixing, setFixing] = useState(false);
  const [number, setNumber] = useState("");
  const [country, setCountry] = useState(config.defaultCountry);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ ok: true, text: await action() });
      setFixing(false);
      onChanged();
    } catch (e) {
      // Fail visibly: the ambassador must know when nothing was changed.
      setMessage({ ok: false, text: e instanceof ApiError ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const time = new Date(photo.capturedAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });

  return (
    <li>
      <div className="photo-row">
        <span className="time">{time}</span>
        <span className="phone">{photo.phoneMasked ?? "Number deleted"}</span>
        <span className={`chip chip-${photo.state}`}>{photo.label}</span>
      </div>
      {photo.error && <p className="error small">{photo.error}</p>}
      <div className="row-actions">
        {photo.canRetry && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await api.retry(photo.photoId);
                return "Queued again. It will send automatically.";
              })
            }
          >
            Retry
          </button>
        )}
        {photo.canResend && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const result = await api.resend(photo.photoId);
                return result.result === "duplicate" ? "Already resent." : "Resent.";
              })
            }
          >
            Resend
          </button>
        )}
        {photo.canFixNumber && !fixing && (
          <button type="button" disabled={busy} onClick={() => setFixing(true)}>
            Fix number
          </button>
        )}
      </div>
      {fixing && (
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
            placeholder="Correct mobile number"
            value={number}
            onChange={(e) => setNumber(e.target.value)}
          />
          <button
            type="button"
            className="primary"
            disabled={busy || number.trim() === ""}
            onClick={() =>
              run(async () => {
                const result = await api.fixNumber(photo.photoId, number, country);
                return `Number changed to ${result.phoneMasked ?? "the new number"}. The new link goes by SMS.`;
              })
            }
          >
            Save
          </button>
          <button type="button" onClick={() => setFixing(false)}>
            Cancel
          </button>
        </div>
      )}
      {message && <p className={message.ok ? "ok small" : "error small"}>{message.text}</p>}
    </li>
  );
}
