/**
 * Shown when the kiosk config is missing or unusable (then `reason` says why). Plain markup,
 * server-safe.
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
      <h1 style={{ fontSize: 36, margin: "0 0 16px" }}>The game is not set up yet</h1>
      <p style={{ margin: 0, maxWidth: 640 }}>Please check with a Haier team member.</p>
      {props.reason ? (
        <p style={{ margin: "16px 0 0", maxWidth: 640, opacity: 0.8 }}>Problem: {props.reason}</p>
      ) : null}
    </main>
  );
}
