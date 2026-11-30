import {
  type ClientMessage,
  makeMessage,
  parseMessage,
  type ServerMessage,
  type ServerMessageOf,
  type ServerMessageType,
} from "@haier/shared";

/**
 * A WebSocket test client. Every received message is checked against the shared schema. `next`
 * returns the earliest message not yet returned that has the type (and matches the predicate),
 * waiting for one if needed.
 */
export class TestClient {
  readonly received: ServerMessage[] = [];
  readonly invalid: string[] = [];
  private readonly consumed = new Set<number>();
  private waiters: (() => void)[] = [];

  readonly socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const parsed = parseMessage(String(event.data), "server");
      if (parsed.ok) this.received.push(parsed.message);
      else this.invalid.push(`${parsed.error}: ${String(event.data)}`);
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  static async open(url: string): Promise<TestClient> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error(`could not open ${url}`)), {
        once: true,
      });
    });
    return new TestClient(socket);
  }

  send(body: Omit<ClientMessage, "v" | "id"> | Record<string, unknown>): string {
    const message = makeMessage(body as Omit<ClientMessage, "v" | "id">);
    this.socket.send(JSON.stringify(message));
    return message.id;
  }

  async next<T extends ServerMessageType>(
    type: T,
    predicate: (m: ServerMessageOf<T>) => boolean = () => true,
    timeoutMs = 2000,
  ): Promise<ServerMessageOf<T>> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      for (let i = 0; i < this.received.length; i++) {
        const m = this.received[i] as ServerMessage;
        if (!this.consumed.has(i) && m.type === type && predicate(m as ServerMessageOf<T>)) {
          this.consumed.add(i);
          return m as ServerMessageOf<T>;
        }
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        const seen = this.received.filter((_, i) => !this.consumed.has(i)).map((m) => m.type);
        throw new Error(`timed out waiting for ${type}; saw ${seen.join(", ") || "nothing"}`);
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left);
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
  }

  close(): void {
    this.socket.close();
  }
}
