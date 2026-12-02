import { parseTennisMessage } from "@haier/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The PlayCanvas bridge script (`mock-game/haier-bridge.mjs`) on the engine stand-in, framed by
 * the dev wrapper's origin. Every message it posts must parse under the shared contract.
 */
const SESSION = "6f1c2a4e-1b2c-4d3e-8f90-123456789abc";
const WRAPPER = "http://localhost:5173";
// Plain JavaScript files, loaded by path so the type checker leaves them alone.
const BRIDGE = "../mock-game/haier-bridge.mjs";
const FAKE_PC = "../mock-game/fake-playcanvas.mjs";

interface Bridge {
  initialize(): void;
  fire(name: string): void;
}
interface FakeApp {
  fire(name: string, ...args: unknown[]): void;
}

let postMessage: ReturnType<typeof vi.fn>;
const running: Bridge[] = [];

async function startBridge(referrer = `${WRAPPER}/`) {
  const { HaierBridge } = (await import(/* @vite-ignore */ BRIDGE)) as {
    HaierBridge: new (args: { app: FakeApp }) => Bridge;
  };
  const { createFakeApp } = (await import(/* @vite-ignore */ FAKE_PC)) as {
    createFakeApp: (canvas: HTMLCanvasElement) => FakeApp;
  };
  vi.spyOn(document, "referrer", "get").mockReturnValue(referrer);
  const canvas = document.createElement("canvas");
  const app = createFakeApp(canvas);
  const bridge = new HaierBridge({ app });
  bridge.initialize();
  running.push(bridge);
  return { app, bridge, canvas };
}

function posted() {
  return postMessage.mock.calls.map(([data, origin]) => {
    const message = parseTennisMessage(data, SESSION);
    if (!message) throw new Error(`not a v1 message: ${JSON.stringify(data)}`);
    return { type: message.type, payload: message.payload, origin };
  });
}

beforeEach(() => {
  window.history.replaceState(null, "", `/game/index.html?session=${SESSION}`);
  postMessage = vi.fn();
  vi.spyOn(window, "parent", "get").mockReturnValue({ postMessage } as unknown as Window);
});

afterEach(() => {
  for (const bridge of running.splice(0)) bridge.fire("destroy");
  window.history.replaceState(null, "", "/");
});

describe("haier-bridge.mjs", () => {
  it("posts game:ready on initialize, to the wrapper's exact origin", async () => {
    await startBridge();
    expect(posted()).toEqual([
      { type: "game:ready", payload: { loadMs: expect.any(Number) }, origin: WRAPPER },
    ]);
  });

  it("posts game:activity on input, at most once every 10 s", async () => {
    installClock();
    await startBridge();
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new Event("touchstart"));
    vi.advanceTimersByTime(9_000);
    window.dispatchEvent(new Event("keydown"));
    vi.advanceTimersByTime(1_000);
    window.dispatchEvent(new Event("pointerdown"));
    expect(posted().filter((m) => m.type === "game:activity")).toHaveLength(2);
  });

  it("posts game:over once, from the app event haier:over", async () => {
    const { app } = await startBridge();
    app.fire("haier:over", { score: 1200.4, appliance: "fridge", outcome: "finished" });
    app.fire("haier:over", { score: 5 });
    window.dispatchEvent(new Event("pointerdown"));
    const after = posted().slice(1);
    expect(after).toEqual([
      {
        type: "game:over",
        payload: {
          score: 1200,
          durationMs: expect.any(Number),
          appliance: "fridge",
          outcome: "finished",
        },
        origin: WRAPPER,
      },
    ]);
  });

  it("leaves out an appliance or outcome the wrapper would reject, so game:over still counts", async () => {
    const { app } = await startBridge();
    app.fire("haier:over", { score: 1e300, appliance: "Big Fridge", outcome: "won" });
    expect(posted().at(-1)).toEqual({
      type: "game:over",
      payload: { score: Number.MAX_SAFE_INTEGER, durationMs: expect.any(Number) },
      origin: WRAPPER,
    });
  });

  it("posts game:error WEBGL_CONTEXT_LOST when the canvas loses its context", async () => {
    const { canvas } = await startBridge();
    canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(posted().at(-1)).toMatchObject({
      type: "game:error",
      payload: { code: "WEBGL_CONTEXT_LOST" },
    });
  });

  it("posts nothing when framed by an origin that is not allowed", async () => {
    await startBridge("https://evil.example.com/");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("removes its listeners on destroy", async () => {
    const { app, bridge, canvas } = await startBridge();
    bridge.fire("destroy");
    window.dispatchEvent(new Event("pointerdown"));
    canvas.dispatchEvent(new Event("webglcontextlost"));
    app.fire("haier:over", { score: 1 });
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});

/** The bridge throttles with `performance.now()`. */
function installClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
}
