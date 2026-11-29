import type { TennisEntry } from "@haier/shared";
import { newUuid } from "@haier/shared";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { KioskConfig } from "../src/config.ts";
import { createEntrySaver, type SaveResult } from "../src/entry-saver.ts";
import { EntryOutbox } from "../src/outbox.ts";
import type { CreateServices, DeviceHealth, KioskServices } from "../src/services.ts";
import { KioskApp } from "../src/TennisKiosk.tsx";
import {
  baseConfig,
  freshStore,
  GAME_ORIGIN,
  installFakeTimers,
  okEntriesFetch,
} from "./helpers.ts";

/** Kiosk services with a real IndexedDB outbox (fake-indexeddb) and a mocked network. */
interface SetupOptions {
  /** Replaces the save path, e.g. to simulate a broken outbox. */
  saveEntry?: (entry: TennisEntry) => Promise<SaveResult>;
  /** Health reported to the kiosk once started. */
  health?: DeviceHealth;
}

function setup(
  configOverrides: Partial<KioskConfig> = {},
  probeResults: boolean[] = [true],
  options: SetupOptions = {},
) {
  const config: KioskConfig = { ...baseConfig, ...configOverrides };
  const fetch = okEntriesFetch();
  const outbox = new EntryOutbox({
    apiBaseUrl: config.apiBaseUrl,
    deviceToken: config.deviceToken,
    flushIntervalMs: 30_000,
    maxBackoffMs: 120_000,
    store: freshStore(),
    fetch,
  });
  const reload = vi.fn();
  const probes = [...probeResults];
  const probe = vi.fn(async () =>
    probes.length > 1 ? (probes.shift() as boolean) : (probes[0] ?? true),
  );
  const saver = createEntrySaver({
    write: (entry) => outbox.enqueue(entry),
    postDirect: (entry) => outbox.postDirect(entry),
    retryMs: 30_000,
  });
  const saveEntry = vi.fn(options.saveEntry ?? ((entry: TennisEntry) => saver.save(entry)));
  const services: KioskServices = {
    saveEntry,
    probe,
    reload,
    newId: newUuid,
    now: () => new Date(),
    markGameOver: vi.fn(),
    lastGameAt: () => null,
    start: (_getStatus, onHealth) => {
      if (options.health) onHealth(options.health);
      return () => {};
    },
  };
  const createServices: CreateServices = () => services;
  const utils = render(<KioskApp config={config} createServices={createServices} />);
  return { ...utils, outbox, fetch, reload, probe, services, saveEntry };
}

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r));
  });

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

function fillForm(name = "Sam", email = "sam@example.com") {
  fireEvent.change(screen.getByLabelText("First name"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: email } });
}

describe("age gate and form", () => {
  it("under 18: straight to the game, nothing collected or stored", async () => {
    const { outbox, fetch } = setup();
    start();
    fireEvent.click(screen.getByRole("button", { name: "No, I'm under 18" }));
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(iframe()).not.toBeNull();
    await flush();
    expect(await outbox.depth()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("adult who skips: game, nothing stored", async () => {
    const { outbox, fetch } = setup();
    start();
    fireEvent.click(screen.getByRole("button", { name: "Yes, I'm 18 or over" }));
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: "Skip and play" }));
    expect(iframe()).not.toBeNull();
    await flush();
    expect(await outbox.depth()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("adult who fills the form but does not opt in: nothing stored", async () => {
    const { outbox, fetch } = setup();
    start();
    fireEvent.click(screen.getByRole("button", { name: "Yes, I'm 18 or over" }));
    fillForm();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await flush();
    expect(iframe()).not.toBeNull();
    expect(await outbox.depth()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("adult who opts in: the entry is queued and sent", async () => {
    const { fetch, outbox } = setup();
    start();
    fireEvent.click(screen.getByRole("button", { name: "Yes, I'm 18 or over" }));
    fillForm("Sam", "Sam@Example.com");
    fireEvent.change(screen.getByLabelText(/Postcode/), { target: { value: "3000" } });
    fireEvent.click(screen.getByRole("button", { name: "Laundry" }));
    fireEvent.click(screen.getByLabelText(baseConfig.consent.marketingLabel));
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await flush();
    await outbox.flush();
    expect(iframe()).not.toBeNull();
    expect(fetch).toHaveBeenCalled();
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toMatchObject({
      adultConfirmed: true,
      firstName: "Sam",
      email: "sam@example.com",
      postcode: "3000",
      appliance: "laundry",
      consentMarketing: true,
      consentVersion: baseConfig.consent.version,
    });
    // The game only ever gets the opaque session id.
    const src = new URL(iframe()?.getAttribute("src") ?? "");
    expect([...src.searchParams.keys()]).toEqual(["session"]);
    expect(src.toString()).not.toContain("sam");
  });

  it("prize draw: a draw entry without marketing consent is kept", async () => {
    const { outbox, fetch } = setup({ prizeDraw: true });
    start();
    fireEvent.click(screen.getByRole("button", { name: "Yes, I'm 18 or over" }));
    fillForm();
    fireEvent.click(screen.getByLabelText(/prize draw/));
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await flush();
    await outbox.flush();
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body.entries[0]).toMatchObject({ consentMarketing: false, prizeDrawEntry: true });
  });

  it("shows accessible errors and does not start the game when invalid", async () => {
    const { outbox } = setup();
    start();
    fireEvent.click(screen.getByRole("button", { name: "Yes, I'm 18 or over" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "sam@" } });
    fireEvent.click(screen.getByLabelText(baseConfig.consent.marketingLabel));
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    const email = screen.getByLabelText("Email");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    const describedBy = email.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy.split(" ")[0] ?? "")?.textContent).toMatch(/email/i);
    expect(screen.getByLabelText("First name").getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(screen.getByLabelText("First name"));
    expect(document.querySelector("[aria-live]")?.textContent).toMatch(/First name/);
    expect(iframe()).toBeNull();
    await flush();
    expect(await outbox.depth()).toBe(0);
  });

  it("uses kiosk-safe input attributes and an unticked opt-in", () => {
    setup();
    start();
    fireEvent.click(screen.getByRole("button", { name: "Yes, I'm 18 or over" }));
    const name = screen.getByLabelText("First name");
    const email = screen.getByLabelText("Email");
    const postcode = screen.getByLabelText(/Postcode/);
    for (const input of [name, email, postcode])
      expect(input.getAttribute("autocomplete")).toBe("off");
    expect(email.getAttribute("type")).toBe("email");
    expect(email.getAttribute("inputmode")).toBe("email");
    expect(postcode.getAttribute("inputmode")).toBe("numeric");
    expect(
      (screen.getByLabelText(baseConfig.consent.marketingLabel) as HTMLInputElement).checked,
    ).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "I'm visiting from overseas" }));
    expect((postcode as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Privacy & terms" }));
    expect(screen.getByRole("dialog", { name: "Privacy & terms" })).toBeTruthy();
    expect(screen.getByText("Para two.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("game iframe and messages", () => {
  function toGame(probeResults?: boolean[]) {
    const ctx = setup({}, probeResults);
    start();
    fireEvent.click(screen.getByRole("button", { name: "No, I'm under 18" }));
    return ctx;
  }

  it("embeds the game sandboxed with autoplay and an opaque session", () => {
    toGame();
    const frame = iframe();
    expect(frame?.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");
    expect(frame?.getAttribute("allow")).toBe("autoplay");
    expect(frame?.getAttribute("src")?.startsWith(baseConfig.gameUrl)).toBe(true);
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
});

describe("timers", () => {
  function toGame(probeResults?: boolean[]) {
    installFakeTimers();
    const ctx = setup({}, probeResults);
    start();
    fireEvent.click(screen.getByRole("button", { name: "No, I'm under 18" }));
    return ctx;
  }

  it("no ready in 25 s: retries once, then the offline screen; reloads once reachable", async () => {
    const { reload, probe } = toGame([false, true]);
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
    expect(probe).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("no game:activity at all: no in-game idle prompt (the hard cap covers it)", async () => {
    const { reload } = toGame();
    post(gameMessage("game:ready", {}));
    await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(screen.queryByText("Still playing?")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("after game:activity, 60 s without more: 'Still playing?' with a 10 s countdown, then reset", async () => {
    const { reload } = toGame();
    post(gameMessage("game:ready", {}));
    act(() => vi.advanceTimersByTime(20_000));
    post(gameMessage("game:activity", {}));
    act(() => vi.advanceTimersByTime(59_000));
    expect(screen.queryByText("Still playing?")).toBeNull();
    act(() => vi.advanceTimersByTime(1_000));
    expect(screen.getByText("Still playing?")).toBeTruthy();
    expect(screen.getByText(/Starting again in 10 s/)).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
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

  it("hard cap: resets after maxGameMs even with activity", async () => {
    installFakeTimers();
    const { reload } = setup({ timers: { maxGameMs: 120_000 } });
    start();
    fireEvent.click(screen.getByRole("button", { name: "No, I'm under 18" }));
    post(gameMessage("game:ready", {}));
    for (let i = 0; i < 3; i += 1) {
      act(() => vi.advanceTimersByTime(39_000));
      post(gameMessage("game:activity", {}));
    }
    expect(reload).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("form idle: 'Need more time?' after 45 s, then reset", async () => {
    installFakeTimers();
    const { reload } = setup();
    start();
    fireEvent.click(screen.getByRole("button", { name: "Yes, I'm 18 or over" }));
    act(() => vi.advanceTimersByTime(45_000));
    expect(screen.getByText("Need more time?")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("thank-you screen resets after 8 s", async () => {
    const { reload } = toGame();
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:over", { score: 5, durationMs: 1 }));
    await act(async () => vi.advanceTimersByTimeAsync(7_999));
    expect(reload).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("staff reset", () => {
  it("five taps within 3 s in the top-right corner reset the kiosk", async () => {
    installFakeTimers();
    const { reload } = setup();
    start();
    fireEvent.click(screen.getByRole("button", { name: "No, I'm under 18" }));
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

  it("works on the offline screen too: a straight reload, no probe", async () => {
    installFakeTimers();
    const { reload, probe } = setup({}, [false]);
    start();
    fireEvent.click(screen.getByRole("button", { name: "No, I'm under 18" }));
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:over", { score: 5, durationMs: 1 }));
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText("Game back in a moment")).toBeTruthy();
    const probes = probe.mock.calls.length;
    const corner = screen.getByTestId("staff-corner");
    for (let i = 0; i < 5; i += 1) fireEvent.pointerDown(corner);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls.length).toBe(probes);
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
    installFakeTimers();
    const ctx = setup({}, probeResults);
    start();
    fireEvent.click(screen.getByRole("button", { name: "No, I'm under 18" }));
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:over", { score: 5, durationMs: 1 }));
    return ctx;
  }

  it("online: reloads the page", async () => {
    const { reload, probe } = toThanks([true]);
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(probe).toHaveBeenCalledTimes(1);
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
    expect(probe).toHaveBeenCalledTimes(3);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("entry safety", () => {
  function toForm(options: SetupOptions = {}) {
    const ctx = setup({}, [true], options);
    start();
    fireEvent.click(screen.getByRole("button", { name: "Yes, I'm 18 or over" }));
    fillForm();
    fireEvent.click(screen.getByLabelText(baseConfig.consent.marketingLabel));
    return ctx;
  }

  it("a double tap on Play makes one entry, with the id made when the form opened", async () => {
    const { saveEntry, outbox } = toForm();
    const play = screen.getByRole("button", { name: "Play" });
    fireEvent.click(play);
    fireEvent.click(play);
    await flush();
    expect(saveEntry).toHaveBeenCalledTimes(1);
    expect(await outbox.depth()).toBeLessThanOrEqual(1);
  });

  it("does not say 'you're in' when the entry could not be written or sent", async () => {
    toForm({ saveEntry: async () => "held" });
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await flush();
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:over", { score: 5, durationMs: 1 }));
    expect(screen.getByText("Thanks for playing!")).toBeTruthy();
    expect(screen.queryByText("Thanks, you're in!")).toBeNull();
  });

  it("says 'you're in' once the entry is in the outbox", async () => {
    toForm();
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await flush();
    post(gameMessage("game:ready", {}));
    post(gameMessage("game:over", { score: 5, durationMs: 1 }));
    expect(screen.getByText("Thanks, you're in!")).toBeTruthy();
  });

  it("never strands the guest on the form if saving throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    toForm({
      saveEntry: async () => {
        throw new Error("boom");
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    await flush();
    expect(iframe()).not.toBeNull();
  });
});

describe("config and staff status", () => {
  it("shows the set-up screen with the reason when the config is invalid", () => {
    setup({ gameUrl: "not a url" });
    expect(screen.getByText("This iPad is not set up yet")).toBeTruthy();
    expect(screen.getByText(/gameUrl/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tap to play" })).toBeNull();
  });

  it("shows the last failure on the staff dot", () => {
    setup({}, [true], { health: { outboxDepth: 2, lastError: "401 bad token" } });
    const status = screen.getByTestId("staff-status");
    expect(status.textContent).toContain("2 queued");
    expect(status.textContent).toContain("401 bad token");
    expect(status.querySelector(".hk-dot")?.getAttribute("data-state")).toBe("error");
  });
});
