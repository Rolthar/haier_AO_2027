import { useCallback, useEffect, useState } from "react";
import { ApiError, api, type CameraSettings, type Recent, type RecentPhoto } from "./api.ts";
import { type EmailEntry, EmailField } from "./EmailField.tsx";

/** The last hour's photos with masked addresses and their state, refreshed every 5 s. */
export function StatusTab() {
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
      {recent && recent.photos.length === 0 && (
        <p className="note status-empty">No photos in the last hour.</p>
      )}
      {!recent && !loadError && (
        <ul className="photo-list status-loading" aria-hidden="true">
          <li />
          <li />
          <li />
        </ul>
      )}
      <ul className="photo-list">
        {recent?.photos.map((photo) => (
          <PhotoRow key={photo.photoId} photo={photo} onChanged={load} />
        ))}
      </ul>
      <CameraLock />
      <p className="note status-footer">
        <a href="/status">Booth status page</a>
      </p>
    </div>
  );
}

/** Lock or unlock the camera's focus, brightness and colour. Shared by every open page. */
function CameraLock() {
  const [camera, setCamera] = useState<CameraSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () => api.camera().then(setCamera, () => undefined);
    void load();
    const timer = window.setInterval(load, 5000);
    return () => window.clearInterval(timer);
  }, []);

  if (!camera) return null;
  const toggle = async () => {
    if (
      camera.locked &&
      !window.confirm("Unlock? The camera goes back to automatic until you lock it again.")
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setCamera(await api.setCameraLock(!camera.locked));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="camera-lock">
      <div className="camera-lock-head">
        <h2>Focus and brightness</h2>
        <span className={`chip ${camera.locked ? "chip-delivered" : "chip-uploading"}`}>
          {camera.locked ? "Locked" : "Automatic"}
        </span>
      </div>
      <p className="note small">
        {camera.locked
          ? "Every photo uses the same focus, brightness and colour. Unlock if the lighting or the camera position changes, then lock again."
          : "The camera adjusts itself for every photo. With someone in the chair under the booth lights, wait a few seconds, then lock. If Flash is on, the photo light comes on for a few seconds while the camera measures."}
      </p>
      {error && <p className="error small">{error}</p>}
      <button type="button" disabled={busy || !camera.open} onClick={toggle}>
        {camera.locked ? "Unlock" : "Lock focus and brightness"}
      </button>
    </section>
  );
}

function PhotoRow({ photo, onChanged }: { photo: RecentPhoto; onChanged: () => void }) {
  const [fixing, setFixing] = useState(false);
  const [entry, setEntry] = useState<EmailEntry>({ check: null, confirmed: false });
  const onEmail = useCallback((next: EmailEntry) => setEntry(next), []);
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
    <li className={`photo-item photo-item-${photo.state}`}>
      <div className="photo-row">
        <span className="time">{time}</span>
        <span className="email">{photo.emailMasked ?? "Address deleted"}</span>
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
        {photo.canFixEmail && !fixing && (
          <button type="button" disabled={busy} onClick={() => setFixing(true)}>
            Fix email
          </button>
        )}
      </div>
      {fixing && (
        <div className="fix-email">
          <EmailField placeholder="Correct email address" onChange={onEmail} />
          <div className="row-actions">
            <button
              type="button"
              className="primary"
              disabled={busy || entry.check === null || !entry.confirmed}
              onClick={() =>
                run(async () => {
                  if (!entry.check) throw new ApiError("Type the correct email address first.");
                  const result = await api.fixEmail(photo.photoId, entry.check.email);
                  const to = result.emailMasked ?? "the new address";
                  return result.result === "applied_on_booth"
                    ? `Email changed to ${to}. The photo goes there when it uploads.`
                    : `Email changed to ${to}. The photo and a new link go there; the old link stops working.`;
                })
              }
            >
              Save
            </button>
            <button type="button" onClick={() => setFixing(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {message && <p className={message.ok ? "ok small" : "error small"}>{message.text}</p>}
    </li>
  );
}
