/**
 * Shown when the Home Screen URL has no valid `?device=…&k=…`, or the config is unusable (then
 * `reason` says why). Plain markup, server-safe. The reason never includes the token.
 */
export function KioskSetupNeeded(props: { reason?: string }) {
  return (
    <main
      style={{
        position: "fixed",
        inset: 0,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: 32,
        background: "#0b1f3a",
        color: "#fff",
        fontFamily: "system-ui, -apple-system, sans-serif",
        fontSize: 20,
        textAlign: "center",
      }}
    >
      <h1 style={{ fontSize: 36, margin: "0 0 16px" }}>This iPad is not set up yet</h1>
      <p style={{ margin: 0, maxWidth: 640 }}>
        Open the kiosk from its set-up link (it ends in <code>?device=bench-1&amp;k=…</code>) and
        add that page to the Home Screen.
      </p>
      {props.reason ? (
        <p style={{ margin: "16px 0 0", maxWidth: 640, opacity: 0.8 }}>Problem: {props.reason}</p>
      ) : null}
    </main>
  );
}
