import { makeMessage, type ServerMessageOf, type ServerMessageType } from "@haier/shared";

/** Builds a server → client message of one type, with `v` and a fresh `id`. */
export function serverMessage<T extends ServerMessageType>(
  type: T,
  body: Omit<ServerMessageOf<T>, "v" | "id" | "type">,
): ServerMessageOf<T> {
  return makeMessage<ServerMessageOf<T>>({ type, ...body } as Omit<ServerMessageOf<T>, "v" | "id">);
}
