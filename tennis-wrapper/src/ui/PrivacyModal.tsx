import { useEffect, useRef, useState } from "react";
import type { ConsentConfig } from "../config.ts";

/** The full privacy and terms text, bundled (no external links), plus a QR code of the policy. */
export function PrivacyModal(props: { consent: ConsentConfig; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [qr, setQr] = useState<string | null>(null);
  const { privacyPolicyUrl } = props.consent;
  const { onClose } = props;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
  }, [onClose]);

  useEffect(() => {
    if (!privacyPolicyUrl) return;
    let cancelled = false;
    import("qrcode")
      .then((QRCode) => QRCode.toString(privacyPolicyUrl, { type: "svg", margin: 1 }))
      .then((svg) => {
        if (!cancelled) setQr(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      })
      .catch(() => {
        if (!cancelled) setQr(null);
      });
    return () => {
      cancelled = true;
    };
  }, [privacyPolicyUrl]);

  const paragraphs = props.consent.fullText
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div className="hk-overlay">
      <div
        className="hk-dialog hk-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hk-privacy-title"
      >
        <h2 id="hk-privacy-title">Privacy &amp; terms</h2>
        <div className="hk-modal-body">
          {paragraphs.map((p, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static text, never reordered.
            <p key={i}>{p}</p>
          ))}
          {privacyPolicyUrl ? (
            <div className="hk-qr">
              {qr ? <img src={qr} alt="QR code for the privacy policy" /> : null}
              <span>Scan to read the full privacy policy on your phone.</span>
            </div>
          ) : null}
        </div>
        <div className="hk-actions">
          <button ref={closeRef} type="button" className="hk-btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
