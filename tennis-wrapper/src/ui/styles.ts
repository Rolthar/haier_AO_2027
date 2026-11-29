/**
 * The kiosk's CSS, rendered in a `<style>` element by the component, so a host app needs no CSS
 * import or loader. Every class starts with `hk-`. The `html, body` rules lock the page down for
 * a Home Screen web app (no pinch, no overscroll, no text selection outside inputs).
 */
export const KIOSK_CSS = `
html, body {
  margin: 0;
  height: 100%;
  overflow: hidden;
  overscroll-behavior: none;
  touch-action: manipulation;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
  background: #0b1f3a;
}
.hk-root {
  --hk-blue: #005bac;
  --hk-blue-dark: #003f7a;
  --hk-ink: #0b1f3a;
  --hk-paper: #ffffff;
  --hk-muted: #4a5a70;
  --hk-error: #b3261e;
  --hk-focus: #ffb000;
  position: fixed;
  inset: 0;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  color: var(--hk-ink);
  background: #0b1f3a;
  font-size: 20px;
  line-height: 1.4;
}
.hk-root *, .hk-root *::before, .hk-root *::after { box-sizing: border-box; }
.hk-root input, .hk-root textarea {
  -webkit-user-select: text;
  user-select: text;
}
.hk-root :focus-visible { outline: 4px solid var(--hk-focus); outline-offset: 2px; }
.hk-sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0;
}

.hk-screen {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: max(24px, env(safe-area-inset-top)) 32px max(24px, env(safe-area-inset-bottom));
  text-align: center;
  color: var(--hk-paper);
}
.hk-screen h1 { font-size: 48px; line-height: 1.15; margin: 0 0 24px; }
.hk-screen p { margin: 0 0 16px; }

.hk-btn {
  min-height: 64px;
  min-width: 64px;
  padding: 12px 32px;
  border-radius: 16px;
  border: 3px solid transparent;
  font: inherit;
  font-size: 24px;
  font-weight: 700;
  cursor: pointer;
  background: var(--hk-blue);
  color: var(--hk-paper);
}
.hk-btn:active { background: var(--hk-blue-dark); }
.hk-btn:disabled { opacity: .6; cursor: default; }
.hk-btn-secondary { background: transparent; border-color: currentColor; color: inherit; }
.hk-btn-light { background: var(--hk-paper); color: var(--hk-blue); }
.hk-btn-row { display: flex; gap: 24px; justify-content: center; flex-wrap: wrap; }
.hk-btn-huge { min-height: 120px; min-width: 320px; font-size: 36px; border-radius: 24px; }
.hk-link-btn {
  min-height: 64px; padding: 0 8px; background: none; border: 0; font: inherit;
  color: var(--hk-blue); text-decoration: underline; cursor: pointer;
}

.hk-attract { cursor: pointer; overflow: hidden; }
.hk-attract video {
  position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; pointer-events: none;
}
.hk-attract-content { position: relative; display: flex; flex-direction: column; align-items: center; }
.hk-attract-title { font-size: 64px; font-weight: 800; margin: 0 0 40px; text-shadow: 0 2px 12px rgba(0,0,0,.5); }
.hk-status {
  position: absolute; left: 16px; bottom: 12px; font-size: 14px; color: rgba(255,255,255,.7);
  display: flex; align-items: center; gap: 8px;
}
.hk-dot { width: 12px; height: 12px; border-radius: 50%; background: #2ecc71; }
.hk-dot[data-state="queued"] { background: #f5a623; }
.hk-dot[data-state="error"] { background: #e74c3c; }

.hk-form-screen {
  position: absolute; inset: 0; overflow-y: auto; -webkit-overflow-scrolling: touch;
  background: #f3f6fa; color: var(--hk-ink);
  padding: max(24px, env(safe-area-inset-top)) 32px calc(48px + var(--hk-keyboard, 0px));
}
.hk-form { max-width: 960px; margin: 0 auto; text-align: left; }
.hk-form h1 { font-size: 36px; margin: 0 0 16px; }
.hk-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 16px 24px; }
.hk-field { display: flex; flex-direction: column; gap: 6px; }
.hk-field-wide { grid-column: 1 / -1; }
.hk-field label, .hk-legend { font-weight: 700; font-size: 20px; }
.hk-optional { font-weight: 400; color: var(--hk-muted); }
.hk-input {
  min-height: 64px; padding: 12px 16px; font: inherit; font-size: 22px;
  border: 2px solid #8a99ad; border-radius: 12px; background: #fff; color: var(--hk-ink); width: 100%;
}
.hk-input:disabled { background: #e4e9f0; color: var(--hk-muted); }
.hk-input[aria-invalid="true"] { border-color: var(--hk-error); border-width: 3px; }
.hk-error { color: var(--hk-error); font-weight: 600; margin: 0; font-size: 18px; }
.hk-chips { display: flex; flex-wrap: wrap; gap: 12px; }
.hk-chip {
  min-height: 64px; padding: 8px 20px; border-radius: 32px; font: inherit; font-size: 20px;
  border: 2px solid var(--hk-blue); background: #fff; color: var(--hk-blue); cursor: pointer;
}
.hk-chip[aria-pressed="true"] { background: var(--hk-blue); color: #fff; }
.hk-fieldset { border: 0; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.hk-check {
  display: flex; align-items: center; gap: 16px; min-height: 64px; padding: 8px 16px;
  border: 2px solid #c5d0de; border-radius: 12px; background: #fff; cursor: pointer;
}
.hk-check input { width: 32px; height: 32px; flex: none; margin: 0; accent-color: var(--hk-blue); }
.hk-notice { font-size: 17px; color: var(--hk-muted); margin: 16px 0 0; }
.hk-summary { margin: 16px 0 0; padding: 12px 16px; border-radius: 12px; border: 2px solid var(--hk-error); background: #fdecea; }
.hk-summary:empty { display: none; }
.hk-summary ul { margin: 4px 0 0; padding-left: 24px; }
.hk-actions { display: flex; gap: 24px; justify-content: space-between; align-items: center; margin-top: 16px; flex-wrap: wrap; }

.hk-game { position: absolute; inset: 0; width: 100%; height: 100%; height: 100dvh; border: 0; background: #000; }
.hk-loading { position: absolute; inset: 0; background: #0b1f3a; }

.hk-overlay {
  position: absolute; inset: 0; z-index: 50; display: flex; align-items: center; justify-content: center;
  background: rgba(11, 31, 58, .85); padding: 32px;
}
.hk-dialog {
  background: #fff; color: var(--hk-ink); border-radius: 24px; padding: 32px; max-width: 720px; width: 100%;
  text-align: center;
}
.hk-dialog h2 { font-size: 36px; margin: 0 0 12px; }
.hk-modal { text-align: left; max-height: 90%; display: flex; flex-direction: column; max-width: 860px; }
.hk-modal-body { overflow-y: auto; -webkit-overflow-scrolling: touch; flex: 1; font-size: 18px; }
.hk-modal-body p { margin: 0 0 12px; }
.hk-qr { display: flex; gap: 16px; align-items: center; margin-top: 16px; font-size: 16px; color: var(--hk-muted); }
.hk-qr img { width: 160px; height: 160px; }

.hk-staff { position: absolute; width: 80px; height: 80px; z-index: 100; }
.hk-staff[data-corner="top-right"] { top: 0; right: 0; }
.hk-staff[data-corner="top-left"] { top: 0; left: 0; }
.hk-staff[data-corner="bottom-right"] { bottom: 0; right: 0; }
.hk-staff[data-corner="bottom-left"] { bottom: 0; left: 0; }

@media (max-width: 760px) {
  .hk-fields { grid-template-columns: 1fr; }
}
`;
