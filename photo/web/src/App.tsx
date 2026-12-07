import { useEffect, useState } from "react";
import { api, type Config } from "./api.ts";
import { PhotoFlow } from "./PhotoFlow.tsx";
import { StatusTab } from "./StatusTab.tsx";
import { useBoothState } from "./useBoothState.ts";

export function App() {
  const { state, connected } = useBoothState();
  const [config, setConfig] = useState<Config | null>(null);
  const [tab, setTab] = useState<"photo" | "status">("photo");

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api.config().then(
        (c) => !cancelled && setConfig(c),
        () => !cancelled && window.setTimeout(load, 2000),
      );
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="app">
      <header>
        <span className="brand">
          Haier
          <span className="brand-label">Performance Lab · Photo</span>
        </span>
        <nav>
          <button
            type="button"
            className={tab === "photo" ? "active" : ""}
            onClick={() => setTab("photo")}
          >
            Photo
          </button>
          <button
            type="button"
            className={tab === "status" ? "active" : ""}
            onClick={() => setTab("status")}
          >
            Status
          </button>
        </nav>
        {!connected && <span className="offline-pill">Booth not connected</span>}
      </header>
      <main>
        {!state || !config ? (
          <div className="screen centered">
            <p>Connecting to the photo booth…</p>
          </div>
        ) : tab === "photo" ? (
          <PhotoFlow state={state} config={config} />
        ) : (
          <StatusTab />
        )}
      </main>
    </div>
  );
}
