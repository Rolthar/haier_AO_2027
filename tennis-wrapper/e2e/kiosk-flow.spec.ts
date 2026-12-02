import { expect, type Page, test } from "@playwright/test";

const KIOSK_ORIGIN = "http://localhost:5173";
const GAME_ORIGIN = "http://localhost:5174";

/** Attract → game → game:over → thank you → probe → reload back to attract. */
async function playOneGame(page: Page, expected: { origin: string; pathname: string }) {
  await page.getByRole("button", { name: "Tap to play" }).click();

  // The game gets only the session id, in a sandboxed iframe.
  const iframe = page.locator("iframe");
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-same-origin");
  const src = new URL((await iframe.getAttribute("src")) ?? "");
  expect(src.origin).toBe(expected.origin);
  expect(src.pathname).toBe(expected.pathname);
  expect([...src.searchParams.keys()]).toEqual(["session"]);

  await expect(page.getByText("Loading the game…")).toBeHidden({ timeout: 15_000 });
  const game = page.frameLocator("iframe");
  // game:ready reached the wrapper through the PlayCanvas bridge script.
  await expect(game.locator("#log")).toContainText("game:ready");
  await game.getByRole("button", { name: "Play" }).click();
  // The tap also sent the optional game:activity (throttled) to the wrapper.
  await expect(game.locator("#log")).toContainText("game:activity");

  await expect(page.getByText("Thanks for playing!")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/You scored \d+/)).toBeVisible();

  // Nothing kept in the kiosk's browser storage.
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);

  // Finish: the probe succeeds, the page reloads to the attract screen.
  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Finish" }).click();
  await reloaded;
  await expect(page.getByRole("button", { name: "Tap to play" })).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
}

test("cross-origin game: attract, game, thank you, probe and reload", async ({ page }) => {
  await page.goto("/");
  await playOneGame(page, { origin: GAME_ORIGIN, pathname: "/" });
});

test("same-origin game at /game/index.html: attract, game, thank you, probe and reload", async ({
  page,
}) => {
  await page.goto("/?game=same-origin");
  await playOneGame(page, { origin: KIOSK_ORIGIN, pathname: "/game/index.html" });
});

test("stock build that posts nothing: load counts as ready, staff reset reloads", async ({
  page,
}) => {
  // Switch the same-origin mock game to "stock build" (kept in localStorage for the next load).
  await page.goto("/game/index.html");
  await page.getByRole("button", { name: "Stock build: OFF" }).click();
  try {
    await page.goto("/?game=same-origin");
    await page.getByRole("button", { name: "Tap to play" }).click();
    await expect(page.getByText("Loading the game…")).toBeHidden({ timeout: 15_000 });
    await expect(page.frameLocator("iframe").locator("#log")).toContainText("stock build");

    const reloaded = page.waitForEvent("load");
    const corner = page.getByTestId("staff-corner");
    for (let i = 0; i < 5; i += 1) await corner.click();
    await reloaded;
    await expect(page.getByRole("button", { name: "Tap to play" })).toBeVisible();
  } finally {
    await page.evaluate(() => localStorage.removeItem("mock-game:stock"));
  }
});

test("link down at 'Tap to play': 'Game back in a moment', then a reload once it is back", async ({
  page,
}) => {
  await page.goto("/");
  await page.route("**/api/v1/health", (route) => route.abort("internetdisconnected"));
  await page.getByRole("button", { name: "Tap to play" }).click();
  await expect(page.getByText("Game back in a moment")).toBeVisible({ timeout: 10_000 });
  await expect(page.locator("iframe")).toHaveCount(0);

  const reloaded = page.waitForEvent("load");
  await page.unroute("**/api/v1/health");
  await reloaded;
  await expect(page.getByRole("button", { name: "Tap to play" })).toBeVisible();
});
