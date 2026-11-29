import { expect, test } from "@playwright/test";

const KIOSK = "/?device=bench-e2e&k=dev-token-123456";
const GAME_ORIGIN = "http://localhost:5174";

interface MockState {
  entries: { email: string; consentMarketing: boolean; firstName: string }[];
  heartbeats: number;
  lastHeartbeat: { kind: string; state: string; outboxDepth: number } | null;
}

test("adult flow: form with opt-in, cross-origin game, thank you, probe and reload", async ({
  page,
  request,
}) => {
  const email = `e2e-${Date.now()}@example.com`;
  await page.goto(KIOSK);

  await page.getByRole("button", { name: "Tap to play" }).click();
  await page.getByRole("button", { name: "Yes, I'm 18 or over" }).click();
  await page.getByLabel("First name").fill("Sam");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel(/Postcode/).fill("3000");
  await page.getByRole("button", { name: "Fridge" }).click();
  await page.getByLabel(/can email me news and offers/).check();
  await page.getByRole("button", { name: "Play", exact: true }).click();

  // The game runs on another origin and gets only the session id.
  const iframe = page.locator("iframe");
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-same-origin");
  const src = new URL((await iframe.getAttribute("src")) ?? "");
  expect(src.origin).toBe(GAME_ORIGIN);
  expect([...src.searchParams.keys()]).toEqual(["session"]);

  // game:ready lifts the loading cover; then play a match.
  await expect(page.getByText("Loading the game…")).toBeHidden({ timeout: 15_000 });
  const game = page.frameLocator("iframe");
  await game.getByRole("button", { name: "Play" }).click();
  // The tap also sent the optional game:activity (throttled) to the wrapper.
  await expect(game.locator("#log")).toContainText("game:activity");

  await expect(page.getByText("Thanks for playing!")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/You scored \d+/)).toBeVisible();
  await expect(page.getByText("Thanks, you're in!")).toBeVisible();

  // The entry reached the (mock) cloud through the outbox, with the bearer token.
  await expect
    .poll(async () => {
      const state = (await (await request.get("/__mock/state")).json()) as MockState;
      return state.entries.find((e) => e.email === email) ?? null;
    })
    .toMatchObject({ firstName: "Sam", consentMarketing: true });

  // No personal data in browser storage or the URL.
  const leaked = await page.evaluate(
    (needle) =>
      JSON.stringify({ ...localStorage }).includes(needle) ||
      JSON.stringify({ ...sessionStorage }).includes(needle) ||
      location.href.includes(needle),
    email,
  );
  expect(leaked).toBe(false);

  // Finish: probe succeeds, page reloads to the attract screen.
  const reloaded = page.waitForEvent("load");
  await page.getByRole("button", { name: "Finish" }).click();
  await reloaded;
  await expect(page.getByRole("button", { name: "Tap to play" })).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);

  const state = (await (await request.get("/__mock/state")).json()) as MockState;
  expect(state.heartbeats).toBeGreaterThan(0);
  expect(state.lastHeartbeat).toMatchObject({ kind: "bench" });
});
