import { newUuid } from "@haier/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { KioskConfig } from "../src/config.ts";
import type { CreateServices, KioskServices } from "../src/services.ts";
import { KioskApp } from "../src/TennisKiosk.tsx";
import { baseConfig, GAME_ORIGIN, installFakeTimers } from "./helpers.ts";

function setup(configOverrides: Partial<KioskConfig> = {}, probeResults: boolean[] = [true]) {
  const config: KioskConfig = { ...baseConfig, ...configOverrides };
  const reload = vi.fn();
  const probes = [...probeResults];
  const probe = vi.fn(async () =>
    probes.length > 1 ? (probes.shift() as boolean) : (probes[0] ?? true),
  );
  const services: KioskServices = { probe, reload, newId: newUuid };
  const createServices: CreateServices = () => services;
  const utils = render(<KioskApp config={config} createServices={createServices} />);
  return { ...utils, reload, probe };
}

function iframe(): HTMLIFrameElement | null {
  return document.querySelector("iframe");
}

function sessionOf(frame: HTMLIFrameElement | null): string {
  const id = new URL(frame?.getAttribute("src") ?? "").searchParams.get("session");
  if (!id) throw new Error("no session");
  return id;
}

function post(
  data: unknown,
  options: { origin?: string; source?: MessageEventSource | null } = {},
) {
  const frame = iframe();
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data,
        origin: options.origin ?? GAME_ORIGIN,
        source: options.source === undefined ? (frame?.contentWindow ?? null) : options.source,
      }),
    );
  });
}

function gameMessage(type: string, payload: unknown, sessionId = sessionOf(iframe())) {
  return { proto: "haier-ao", v: 1, type, sessionId, payload };
}

function start() {
  fireEvent.click(screen.getByRole("button", { name: "Tap to play" }));
}

function toGame(configOverrides: Partial<KioskConfig> = {}, probeResults?: boolean[]) {
  installFakeTimers();
  const ctx = setup(configOverrides, probeResults);
  start();
  return ctx;
}

describe("attract screen", () => {
  it("asks for nothing: one tap starts the game", () => {
    setup();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    start();
    expect(iframe()).not.toBeNull();
  });

  it("plays the attract video muted and looping when one is set", () => {
    setup({ attractVideoUrl: "/play/attract.mp4" });
    const video = document.querySelector("video");
    expect(video?.getAttribute("src")).toBe("/play/attract.mp4");
    expect(video?.muted).toBe(true);
    expect(video?.loop).toBe(true);
  });
});

describe("preload", () => {
  it("loads the game hidden behind the attract screen; the tap reveals that same frame, ready", () => {
    setup({ preload: true });
    const frame = iframe();
    expect(frame?.style.visibility).toBe("hidden");
    expect(screen.getByRole("button", { name: "Tap to play" })).toBeTruthy();
    expect(screen.queryByText("Loading the game…")).toBeNull();
    post(gameMessage("game:ready", {}));
    start();
    expect(iframe()).toBe(frame);
    expect(frame?.style.visibility).toBe("");
    expect(screen.queryByText("Loading the game…")).toBeNull();
    post(gameMessage("game:over", { score: 7, durationMs: 1000 }));
    expect(screen.getByText("You scored 7")).toBeTruthy();
  });

  it("a tap before the preload is ready shows the loading cover on the same frame", () => {
    setup({ preload: true });
    const frame = iframe();
    start();
    expect(iframe()).toBe(frame);
    expect(screen.getByText("Loading the game…")).toBeTruthy();
  });

  it("an error while preloading drops the frame; the tap loads a fresh game", () => {
    setup({ preload: true });
    const first = sessionOf(iframe());
    post(gameMessage("game:error", { code: "WEBGL_CONTEXT_LOST" }));
    expect(iframe()).toBeNull();
    start();
    expect(sessionOf(iframe())).not.toBe(first);
  });
});

describe("game iframe and messages", () => {
  it("embeds the game sandboxed with autoplay and an opaque session", () => {
    toGame();
    const frame = iframe();
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");
    expect(frame?.getAttribute("allow")).toBe("autoplay");
    expect(frame?.getAttribute("src")?.startsWith(baseConfig.gameUrl)).toBe(true);
    expect([...new URL(frame?.getAttribute("src") ?? "").searchParams.keys()]).toEqual(["session"]);
    expect(sessionOf(frame)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("ready hides the loading cover; game:over shows the thank-you screen with the score", () => {
    toGame();
    expect(screen.getByText("Loading the game…")).toBeTruthy();
    post(gameMessage("game:ready", {}));
    expect(screen.queryByText("Loading the game…")).toBeNull();
    post(gameMessage("game:over", { score: 1234, durationMs: 9_000 }));
    expect(screen.getByText("Thanks for playing!")).toBeTruthy();
    expect(screen.getByText("You scored 1234")).toBeTruthy();
  });

  it("ignores messages from the wrong origin, the wrong window or another session", () => {
    toGame();
    post(gameMessage("game:ready", {}), { origin: "https://evil.example.com" });
    post(gameMessage("game:ready", {}), { origin: window.location.origin });
    post(gameMessage("game:ready", {}), { source: window });
    post(gameMessage("game:ready", {}, "11111111-2222-4333-8444-555555555555"));
    expect(screen.getByText("Loading the game…")).toBeTruthy();
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:over", { score: 1, durationMs: 1 }), {
      origin: "https://evil.example.com",
    });
    expect(screen.queryByText("Thanks for playing!")).toBeNull();
  });

  it("game:error while loading retries with a new session", () => {
    toGame();
    const first = sessionOf(iframe());
    post(gameMessage("game:error", { code: "LOAD_FAILED" }));
    expect(sessionOf(iframe())).not.toBe(first);
    expect(screen.getByText("Game is warming up…")).toBeTruthy();
  });

  it("game:error after ready (e.g. WebGL context lost) ends the game", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    toGame();
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:error", { code: "WEBGL_CONTEXT_LOST" }));
    expect(screen.getByText("Thanks for playing!")).toBeTruthy();
    expect(screen.queryByText(/You scored/)).toBeNull();
  });
});

describe("races and failures around ready", () => {
  it("load and game:activity before a re-render: neither undoes the other", () => {
    toGame();
    const frame = iframe();
    if (!frame) throw new Error("no iframe");
    const session = sessionOf(frame);
    act(() => {
      frame.dispatchEvent(new Event("load"));
      window.dispatchEvent(
        new MessageEvent("message", {
          data: gameMessage("game:activity", {}, session),
          origin: GAME_ORIGIN,
          source: frame.contentWindow,
        }),
      );
    });
    expect(screen.queryByText("Loading the game…")).toBeNull();
    // Still ready: the ready timeout does not fire a retry.
    act(() => vi.advanceTimersByTime(30_000));
    expect(iframe()).toBe(frame);
    // And the activity counted: the idle prompt runs.
    act(() => vi.advanceTimersByTime(30_000));
    expect(screen.getByText("Still playing?")).toBeTruthy();
  });

  it("game:error LOAD_FAILED after load (assets failed) retries rather than thanking the guest", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    toGame();
    const frame = iframe();
    if (!frame) throw new Error("no iframe");
    const first = sessionOf(frame);
    fireEvent.load(frame);
    post(gameMessage("game:error", { code: "LOAD_FAILED" }));
    expect(screen.queryByText("Thanks for playing!")).toBeNull();
    expect(sessionOf(iframe())).not.toBe(first);
    expect(screen.getByText("Game is warming up…")).toBeTruthy();
  });

  it("link down at 'Tap to play': 'Game back in a moment', not the frame's error page", async () => {
    const { reload, probe } = toGame({}, [false, true]);
    const frame = iframe();
    if (!frame) throw new Error("no iframe");
    // A failed frame still fires load.
    fireEvent.load(frame);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(iframe()).toBeNull();
    expect(screen.getByText("Game back in a moment")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(probe).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a late failed start probe does not touch a game that already ended", async () => {
    installFakeTimers();
    let answer: (ok: boolean) => void = () => {};
    const probe = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)));
    const reload = vi.fn();
    render(
      <KioskApp config={baseConfig} createServices={() => ({ probe, reload, newId: newUuid })} />,
    );
    start();
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:over", { score: 3, durationMs: 1 }));
    await act(async () => answer(false));
    expect(screen.getByText("Thanks for playing!")).toBeTruthy();
    expect(screen.queryByText("Game back in a moment")).toBeNull();
  });
});

describe("a same-origin game (/game/index.html)", () => {
  it("resolves the path on this origin and accepts messages from this origin only", () => {
    toGame({ gameUrl: "/game/index.html" });
    const src = new URL(iframe()?.getAttribute("src") ?? "");
    expect(src.origin).toBe(window.location.origin);
    expect(src.pathname).toBe("/game/index.html");
    post(gameMessage("game:ready", {}), { origin: GAME_ORIGIN });
    expect(screen.getByText("Loading the game…")).toBeTruthy();
    post(gameMessage("game:ready", {}), { origin: window.location.origin });
    expect(screen.queryByText("Loading the game…")).toBeNull();
  });
});

describe("a stock PlayCanvas build that posts no messages", () => {
  it("the iframe's load event counts as ready, and the hard cap ends the game", async () => {
    const { reload } = toGame({ timers: { maxGameMs: 120_000 } });
    const frame = iframe();
    if (!frame) throw new Error("no iframe");
    fireEvent.load(frame);
    expect(screen.queryByText("Loading the game…")).toBeNull();
    // No retry: the ready timeout is off once loaded.
    act(() => vi.advanceTimersByTime(60_000));
    expect(iframe()).toBe(frame);
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText("Thanks for playing!")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("timers", () => {
  it("not ready in 25 s: retries once, then the offline screen; reloads once reachable", async () => {
    const { reload, probe } = toGame({}, [true, false, true]);
    const first = sessionOf(iframe());
    act(() => vi.advanceTimersByTime(24_999));
    expect(sessionOf(iframe())).toBe(first);
    act(() => vi.advanceTimersByTime(1));
    const second = sessionOf(iframe());
    expect(second).not.toBe(first);
    expect(screen.getByText("Game is warming up…")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(25_000));
    expect(iframe()).toBeNull();
    expect(screen.getByText("Game back in a moment")).toBeTruthy();
    expect(reload).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(probe).toHaveBeenCalledTimes(3);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("no game:activity at all: no in-game idle prompt (the hard cap covers it)", async () => {
    const { reload } = toGame();
    post(gameMessage("game:ready", {}));
    await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(screen.queryByText("Still playing?")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("after game:activity, 60 s without more: 'Still playing?' with a 10 s countdown, then thanks and reset", async () => {
    const { reload } = toGame();
    post(gameMessage("game:ready", {}));
    act(() => vi.advanceTimersByTime(20_000));
    post(gameMessage("game:activity", {}));
    act(() => vi.advanceTimersByTime(59_000));
    expect(screen.queryByText("Still playing?")).toBeNull();
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getByText("Still playing?")).toBeTruthy();
    expect(screen.getByText(/Starting again in 10 s/)).toBeTruthy();
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Thanks for playing!")).toBeTruthy();
    expect(iframe()).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("more game:activity or 'Keep playing' restarts the idle clock; blur means nothing", async () => {
    const { reload } = toGame();
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:activity", {}));
    act(() => vi.advanceTimersByTime(50_000));
    post(gameMessage("game:activity", {}));
    act(() => vi.advanceTimersByTime(50_000));
    expect(screen.queryByText("Still playing?")).toBeNull();
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText("Still playing?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep playing" }));
    expect(screen.queryByText("Still playing?")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(59_000));
    expect(reload).not.toHaveBeenCalled();
    expect(iframe()).not.toBeNull();
  });

  it("ignores game:activity from the wrong origin", () => {
    toGame();
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:activity", {}), { origin: "https://evil.example.com" });
    act(() => vi.advanceTimersByTime(70_000));
    expect(screen.queryByText("Still playing?")).toBeNull();
  });

  it("hard cap: ends the game after maxGameMs even with activity", async () => {
    const { reload } = toGame({ timers: { maxGameMs: 120_000 } });
    post(gameMessage("game:ready", {}));
    for (let i = 0; i < 3; i += 1) {
      act(() => vi.advanceTimersByTime(39_000));
      post(gameMessage("game:activity", {}));
    }
    expect(screen.queryByText("Thanks for playing!")).toBeNull();
    act(() => vi.advanceTimersByTime(3_000));
    expect(screen.getByText("Thanks for playing!")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("thank-you screen resets after 5 s", async () => {
    const { reload } = toGame();
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:over", { score: 5, durationMs: 1 }));
    await act(async () => vi.advanceTimersByTimeAsync(4_999));
    expect(reload).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("staff reset", () => {
  it("five taps within 3 s in the top-right corner reload the kiosk", async () => {
    const { reload } = toGame();
    const corner = screen.getByTestId("staff-corner");
    for (let i = 0; i < 4; i += 1) {
      fireEvent.pointerDown(corner);
      act(() => vi.advanceTimersByTime(500));
    }
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(reload).not.toHaveBeenCalled();
    fireEvent.pointerDown(corner);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("probes first: with the link down it shows 'Game back in a moment', never a dead reload", async () => {
    const { reload, probe } = toGame({}, [true, false, false, true]);
    post(gameMessage("game:ready", {}));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    const corner = screen.getByTestId("staff-corner");
    for (let i = 0; i < 5; i += 1) fireEvent.pointerDown(corner);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByText("Game back in a moment")).toBeTruthy();
    expect(iframe()).toBeNull();
    // More staff taps start nothing new; the offline screen keeps probing and reloads.
    for (let i = 0; i < 5; i += 1) fireEvent.pointerDown(corner);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(probe).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(probe).toHaveBeenCalledTimes(4);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("sits in the configured corner (top-right by default)", () => {
    const { unmount } = setup();
    expect(screen.getByTestId("staff-corner").getAttribute("data-corner")).toBe("top-right");
    unmount();
    setup({ staffCorner: "bottom-left" });
    expect(screen.getByTestId("staff-corner").getAttribute("data-corner")).toBe("bottom-left");
  });

  it("slow taps do not reset", async () => {
    installFakeTimers();
    const { reload } = setup();
    const corner = screen.getByTestId("staff-corner");
    for (let i = 0; i < 5; i += 1) {
      fireEvent.pointerDown(corner);
      act(() => vi.advanceTimersByTime(1_000));
    }
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("reset after the thank-you screen", () => {
  function toThanks(probeResults: boolean[]) {
    // The first probe is the one "Tap to play" makes.
    const ctx = toGame({}, [true, ...probeResults]);
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:over", { score: 5, durationMs: 1 }));
    return ctx;
  }

  it("online: reloads the page", async () => {
    const { reload, probe } = toThanks([true]);
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(probe).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Game back in a moment")).toBeNull();
  });

  it("offline: removes the game, shows 'Game back in a moment', keeps probing, then reloads", async () => {
    const { reload, probe } = toThanks([false, false, true]);
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("Game back in a moment")).toBeTruthy();
    expect(iframe()).toBeNull();
    expect(reload).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(reload).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(probe).toHaveBeenCalledTimes(4);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("config", () => {
  it("shows the set-up screen with the reason when the config is invalid", () => {
    setup({ gameUrl: "not a url" });
    expect(screen.getByText("The game is not set up yet")).toBeTruthy();
    expect(screen.getByText(/gameUrl/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tap to play" })).toBeNull();
  });

  it("keeps nothing in browser storage", () => {
    toGame();
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:over", { score: 5, durationMs: 1 }));
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});
