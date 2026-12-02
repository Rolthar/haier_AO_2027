import { vi } from "vitest";
import type { KioskConfig } from "../src/config.ts";

export const GAME_ORIGIN = "https://game.example.com";

export const baseConfig: KioskConfig = {
  gameUrl: `${GAME_ORIGIN}/haier-ao/index.html`,
};

/** Fake timers for the kiosk's timeouts and countdowns. */
export function installFakeTimers() {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
}
