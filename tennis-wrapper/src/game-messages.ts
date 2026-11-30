/**
 * Receiving the game's `postMessage` events (contract v1 in `@haier/shared/tennis-contract`).
 * A message is accepted only if all three hold: the origin is on the allowlist, `event.source` is
 * the game iframe's window, and the data is a valid v1 message for the current session.
 * Anything else is dropped silently.
 */
import { isAllowedOrigin, parseTennisMessage, type TennisMessage } from "@haier/shared";

export interface GameMessageFilter {
  allowedOrigins: readonly string[];
  /** The game iframe's `contentWindow`. Null while there is no iframe. */
  expectedSource: () => MessageEventSource | null | undefined;
  sessionId: string;
}

type MessageLike = Pick<MessageEvent, "origin" | "source" | "data">;

export function acceptGameMessage(
  event: MessageLike,
  filter: GameMessageFilter,
): TennisMessage | null {
  if (!isAllowedOrigin(event.origin, filter.allowedOrigins)) return null;
  const source = filter.expectedSource();
  if (!source || event.source !== source) return null;
  return parseTennisMessage(event.data, filter.sessionId);
}

/**
 * Returns a `message` listener that calls `onMessage` for accepted messages. `game:over` is
 * delivered at most once per session; repeats are ignored.
 */
export function createGameMessageListener(
  filter: GameMessageFilter,
  onMessage: (message: TennisMessage) => void,
): (event: MessageEvent) => void {
  let over = false;
  return (event) => {
    const message = acceptGameMessage(event, filter);
    if (!message) return;
    if (message.type === "game:over") {
      if (over) return;
      over = true;
    }
    onMessage(message);
  };
}
