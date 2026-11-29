import { useEffect, useRef, useState } from "react";
import type { BoothState } from "./api.ts";

/**
 * The Pi's state over server-sent events. The Pi sends the full state on connect and on every
 * change, so a reloaded page or a dropped connection catches up straight away. EventSource
 * reconnects by itself.
 */
export function useBoothState(): { state: BoothState | null; connected: boolean } {
  const [state, setState] = useState<BoothState | null>(null);
  const [connected, setConnected] = useState(false);
  const firstReload = useRef<number | null>(null);

  useEffect(() => {
    const source = new EventSource("/api/events");
    source.addEventListener("state", (event) => {
      const next = JSON.parse((event as MessageEvent<string>).data) as BoothState;
      // A "reload" command from the cloud: reload once the page has seen a newer reloadSeq.
      if (firstReload.current === null) firstReload.current = next.reloadSeq;
      else if (next.reloadSeq !== firstReload.current) window.location.reload();
      setState(next);
      setConnected(true);
    });
    source.onerror = () => setConnected(false);
    return () => source.close();
  }, []);

  return { state, connected };
}
