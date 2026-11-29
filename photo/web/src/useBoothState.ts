import { useEffect, useRef, useState } from "react";
import type { BoothState } from "./api.ts";

/**
 * The Pi's state over server-sent events. The Pi sends the full state on connect and on every
 * change, so a reloaded page or a dropped connection catches up straight away. EventSource
 * reconnects by itself after an error, but not once it has closed (Safari can close it while
 * the page is hidden), so the page opens a new one when it comes back into view.
 */
export function useBoothState(): { state: BoothState | null; connected: boolean } {
  const [state, setState] = useState<BoothState | null>(null);
  const [connected, setConnected] = useState(false);
  const firstReload = useRef<number | null>(null);

  useEffect(() => {
    let source: EventSource | null = null;

    const open = () => {
      source?.close();
      const next = new EventSource("/api/events");
      next.addEventListener("state", (event) => {
        const snapshot = JSON.parse((event as MessageEvent<string>).data) as BoothState;
        // A "reload" command from the cloud: reload once the page has seen a newer reloadSeq.
        if (firstReload.current === null) firstReload.current = snapshot.reloadSeq;
        else if (snapshot.reloadSeq !== firstReload.current) window.location.reload();
        setState(snapshot);
        setConnected(true);
      });
      next.onerror = () => setConnected(next.readyState === EventSource.OPEN);
      source = next;
    };

    const onVisible = () => {
      if (document.visibilityState === "visible" && source?.readyState === EventSource.CLOSED) {
        open();
      }
    };

    open();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      source?.close();
    };
  }, []);

  return { state, connected };
}
