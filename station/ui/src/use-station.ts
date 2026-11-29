import { useEffect, useState, useSyncExternalStore } from "react";
import {
  type ClientCommand,
  type ConnectionOptions,
  StationConnection,
  type StationView,
} from "./connection.ts";

export interface UseStation extends StationView {
  send(command: ClientCommand): string | null;
  reconnect(): void;
}

/** Connects to the station for the lifetime of the component and re-renders on every change. */
export function useStation(options: ConnectionOptions): UseStation {
  const [connection] = useState(() => new StationConnection(options));
  useEffect(() => {
    connection.start();
    return () => connection.stop();
  }, [connection]);
  const view = useSyncExternalStore(connection.subscribe, connection.getView);
  return {
    ...view,
    send: (command) => connection.send(command),
    reconnect: () => connection.reconnect(),
  };
}
