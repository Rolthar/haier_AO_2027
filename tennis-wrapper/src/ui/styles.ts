/**
 * The kiosk's CSS, rendered in a `<style>` element by the component, so a host app needs no CSS
 * import or loader. Every class starts with `hk-`. The `html, body` rules lock the page down for
 * a Home Screen web app (no pinch, no overscroll, no text selection).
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
.hk-root :focus-visible { outline: 4px solid var(--hk-focus); outline-offset: 2px; }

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
.hk-btn-light { background: var(--hk-paper); color: var(--hk-blue); }

.hk-attract { cursor: pointer; overflow: hidden; }
.hk-attract video {
  position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; pointer-events: none;
}
.hk-attract-content { position: relative; display: flex; flex-direction: column; align-items: center; }
.hk-attract-title { font-size: 64px; font-weight: 800; margin: 0 0 40px; text-shadow: 0 2px 12px rgba(0,0,0,.5); }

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

.hk-staff { position: absolute; width: 80px; height: 80px; z-index: 100; }
.hk-staff[data-corner="top-right"] { top: 0; right: 0; }
.hk-staff[data-corner="top-left"] { top: 0; left: 0; }
.hk-staff[data-corner="bottom-right"] { bottom: 0; right: 0; }
.hk-staff[data-corner="bottom-left"] { bottom: 0; left: 0; }
`;
