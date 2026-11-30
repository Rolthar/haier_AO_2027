/**
 * The Precision game process. It polls the station server's game API like any game would:
 *
 *   GET /game/session (every 500 ms) → POST start → countdown → random pause → LAUNCH → judge
 *   → POST result → result and leaderboard on the TV → attract
 *
 * - The press is judged against `target = launch + calibration offset + distance / speed`
 *   (`judge.ts`), using the kernel timestamp of the press.
 * - A press before launch is too early. The first gets a retry: presses are ignored for 1 s (so
 *   a double tap does not use up the retry), the strip flashes red, and the countdown restarts.
 *   The second ends the game.
 * - No press before the light has left the strip is a miss.
 * - If the session disappears from `GET /game/session` (the docent aborted or replaced it), the
 *   run stops and nothing is posted.
 * - If the LED controller is missing at launch, the game posts `fault`, so the docent sees it.
 * - Each poll reports the button and LED controller (`?button=ok|down&plasma=ok|down`), which
 *   the station shows on the iPad.
 */
import {
  type GameResultResponse,
  GameResultResponseSchema,
  GameSessionResponseSchema,
  GameStartResponseSchema,
  gameApiPaths,
  type LeaderboardEntry,
  type Outcome,
  type PrecisionSettings,
} from "@haier/shared";
import type { Logger } from "pino";
import type { Button, ButtonEvent } from "./button.ts";
import { LOCKOUT_MS } from "./gpiomon.ts";
import { judgePress, missDeadlineNs, randomPauseMs, STRIP, type StripGeometry } from "./judge.ts";
import type { PlasmaLink } from "./plasma.ts";

export const POLL_MS = 500;
/** Presses are ignored this long after a too-early retry. */
export const RETRY_IGNORE_MS = 1000;
/** The firmware's RESULT flash lasts 1.2 s; IDLE waits for it after a too-early press. */
export const RESULT_FLASH_MS = 1200;
/** The button reader reports a press after its lockout; the miss timer waits that long too. */
export const PRESS_REPORT_GRACE_MS = LOCKOUT_MS + 20;
const ATTRACT_PATTERN = 1;

/** What the TV page shows. */
export interface TvState {
  phase: "attract" | "countdown" | "watch" | "result" | "leaderboard";
  player: string | null;
  /** Time left in the countdown, while `phase` is `countdown`. */
  countdownLeftMs: number | null;
  /** The countdown is a retry after a too-early press. */
  retry: boolean;
  result: {
    outcome: Outcome;
    score: number | null;
    rank: number | null;
  } | null;
  /** Today's top 10 from the station. */
  leaderboard: LeaderboardEntry[];
  highlightEntryId: string | null;
  stationReachable: boolean;
}

interface Run {
  sessionId: string;
  player: string;
  settings: PrecisionSettings;
  attempt: number;
  phase: "countdown" | "pause" | "launching" | "running" | "posting";
  countdownEndsAt: number;
  launchNs: bigint | null;
  deadlineNs: bigint | null;
  ignorePressesUntil: number;
}

export interface PrecisionGameOptions {
  stationUrl: string;
  button: Button;
  plasma: PlasmaLink;
  log: Logger;
  geometry?: StripGeometry;
  random?: () => number;
  pollMs?: number;
}

export class PrecisionGame {
  private run: Run | null = null;
  private tv: TvState = {
    phase: "attract",
    player: null,
    countdownLeftMs: null,
    retry: false,
    result: null,
    leaderboard: [],
    highlightEntryId: null,
    stationReachable: false,
  };
  /** Sessions this game has finished or been refused; never started again. */
  private readonly done = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private showTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private polling = false;
  private stopped = false;
  private readonly o: Required<Omit<PrecisionGameOptions, "random">> & { random: () => number };

  constructor(options: PrecisionGameOptions) {
    this.o = {
      geometry: STRIP,
      random: Math.random,
      pollMs: POLL_MS,
      ...options,
    };
  }

  start(): void {
    this.o.button.onEvent((event) => this.onButton(event));
    this.o.plasma.onStatus(() => {
      // A reconnected controller starts blank; tell it what to show.
      if (this.o.plasma.connected) this.showStripForPhase();
    });
    this.o.button.start();
    this.o.plasma.start();
    this.showStripForPhase();
    this.schedulePoll(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of [this.timer, this.idleTimer, this.showTimer, this.pollTimer]) {
      if (t) clearTimeout(t);
    }
    this.o.button.stop();
    await this.o.plasma.stop();
  }

  /** The TV page's view, computed now. */
  state(): TvState {
    const run = this.run;
    if (run?.phase === "countdown") {
      return { ...this.tv, countdownLeftMs: Math.max(0, run.countdownEndsAt - Date.now()) };
    }
    return { ...this.tv, countdownLeftMs: null };
  }

  get health() {
    return {
      buttonConnected: this.o.button.connected,
      plasmaConnected: this.o.plasma.connected,
      stationReachable: this.tv.stationReachable,
      phase: this.tv.phase,
    };
  }

  // -------------------------------------------------------------------------------------------
  // Polling the station

  private schedulePoll(ms: number): void {
    if (this.stopped) return;
    this.pollTimer = setTimeout(() => void this.poll(), ms);
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const status = (up: boolean | null) => (up === false ? "down" : "ok");
      const query = `?button=${status(this.o.button.connected)}&plasma=${status(this.o.plasma.connected)}`;
      const res = await fetch(`${this.o.stationUrl}${gameApiPaths.session}${query}`, {
        signal: AbortSignal.timeout(2000),
      });
      const body = GameSessionResponseSchema.parse(await res.json());
      this.tv.stationReachable = true;
      if (this.tv.phase !== "result" && this.tv.phase !== "leaderboard") {
        this.tv.leaderboard = body.leaderboard;
      }
      const session = body.session;
      const run = this.run;
      if (run && run.phase !== "posting" && session?.id !== run.sessionId) {
        this.o.log.info({ sessionId: run.sessionId }, "session gone (aborted or replaced)");
        this.endRun();
        void this.o.plasma.send({ type: "attract", pattern: ATTRACT_PATTERN });
        this.setPhase("attract");
      } else if (!run && session && !this.done.has(session.id)) {
        if (session.settings.station !== "precision") {
          this.o.log.error("the station offered non-Precision settings");
        } else {
          await this.begin(session.id, session.player.displayName, session.settings);
        }
      }
    } catch (err) {
      if (this.tv.stationReachable) this.o.log.warn({ err: String(err) }, "station unreachable");
      this.tv.stationReachable = false;
    } finally {
      this.polling = false;
      this.schedulePoll(this.o.pollMs);
    }
  }

  private async begin(sessionId: string, player: string, settings: PrecisionSettings) {
    const res = await fetch(`${this.o.stationUrl}${gameApiPaths.start(sessionId)}`, {
      method: "POST",
      signal: AbortSignal.timeout(2000),
    });
    if (res.status !== 200) {
      this.o.log.warn({ sessionId, status: res.status }, "start refused");
      this.done.add(sessionId);
      return;
    }
    if (GameStartResponseSchema.parse(await res.json()).alreadyStarted) {
      // This process has no record of the session: it restarted mid-game.
      this.o.log.warn({ sessionId, player }, "session was already playing; starting it again");
    }
    this.o.log.info({ sessionId, player }, "game started");
    this.clearShowTimer();
    this.run = {
      sessionId,
      player,
      settings,
      attempt: 1,
      phase: "countdown",
      countdownEndsAt: 0,
      launchNs: null,
      deadlineNs: null,
      ignorePressesUntil: 0,
    };
    this.tv.player = player;
    this.tv.result = null;
    this.tv.highlightEntryId = null;
    this.tv.retry = false;
    this.beginAttempt(this.run, 0);
  }

  // -------------------------------------------------------------------------------------------
  // The game

  private beginAttempt(run: Run, idleDelayMs: number): void {
    run.phase = "countdown";
    run.launchNs = null;
    run.deadlineNs = null;
    run.countdownEndsAt = Date.now() + run.settings.countdownMs;
    this.setPhase("countdown");
    // IDLE also tells the firmware to collect garbage before the run.
    this.sendIdleAfter(idleDelayMs);
    this.after(run.settings.countdownMs, () => {
      run.phase = "pause";
      this.setPhase("watch");
      this.after(randomPauseMs(run.settings, this.o.random), () => void this.launch(run));
    });
  }

  private async launch(run: Run): Promise<void> {
    run.phase = "launching";
    this.clearIdleTimer();
    const sent = await this.o.plasma.send({
      type: "launch",
      speedMps: run.settings.speedMps,
      zoneMm: run.settings.zoneMm,
    });
    if (this.run !== run || run.phase !== "launching") return;
    if (!sent) {
      // The player cannot see the light. Report it; the docent sees the fault and can Replay.
      this.o.log.error("LED controller not connected at launch");
      void this.finish(run, "fault", null);
      return;
    }
    run.launchNs = process.hrtime.bigint();
    run.deadlineNs = missDeadlineNs(run.launchNs, run.settings, this.o.geometry);
    run.phase = "running";
    const waitMs = Number(run.deadlineNs - process.hrtime.bigint()) / 1e6 + PRESS_REPORT_GRACE_MS;
    this.after(Math.max(0, waitMs), () => void this.finish(run, "missed", null));
  }

  private onButton(event: ButtonEvent): void {
    const run = this.run;
    if (event.type !== "press" || !run || run.phase === "posting") return;
    if (Date.now() < run.ignorePressesUntil) return;

    if (run.phase === "running" && run.deadlineNs !== null && event.tsNs > run.deadlineNs) {
      void this.finish(run, "missed", null);
      return;
    }
    const judgement =
      run.phase === "running"
        ? judgePress(event.tsNs, run.launchNs, run.settings, this.o.geometry)
        : ({ outcome: "too_early" } as const);
    if (judgement.outcome === "scored") {
      void this.finish(run, "scored", judgement.errorMs);
      return;
    }
    if (run.attempt === 1) {
      this.clearTimer();
      run.attempt = 2;
      run.ignorePressesUntil = Date.now() + RETRY_IGNORE_MS;
      void this.o.plasma.send({ type: "result", errorMs: null });
      this.tv.retry = true;
      this.beginAttempt(run, RESULT_FLASH_MS);
      return;
    }
    void this.finish(run, "too_early", null);
  }

  private async finish(run: Run, outcome: Outcome, score: number | null): Promise<void> {
    if (this.run !== run || run.phase === "posting") return;
    this.clearTimer();
    this.clearIdleTimer();
    run.phase = "posting";
    void this.o.plasma.send({ type: "result", errorMs: score });
    this.tv.retry = false;
    this.tv.result = { outcome, score, rank: null };
    this.setPhase("result");

    const reply = await this.postResult(run.sessionId, outcome, score);
    this.done.add(run.sessionId);
    if (this.run !== run) return;
    this.endRun();
    if (!reply) {
      this.setPhase("attract");
      void this.o.plasma.send({ type: "attract", pattern: ATTRACT_PATTERN });
      return;
    }
    this.tv.result = { outcome, score, rank: reply.rank };
    this.tv.leaderboard = reply.leaderboard;
    this.tv.highlightEntryId = reply.entryId;
    this.showTimer = setTimeout(() => {
      this.setPhase("leaderboard");
      void this.o.plasma.send({ type: "attract", pattern: ATTRACT_PATTERN });
      this.showTimer = setTimeout(() => this.setPhase("attract"), run.settings.leaderboardMs);
    }, run.settings.resultMs);
  }

  /** Posts the result until the station answers. Null when it refused (aborted or replaced). */
  private async postResult(
    sessionId: string,
    outcome: Outcome,
    score: number | null,
  ): Promise<GameResultResponse | null> {
    for (let attempt = 0; !this.stopped; attempt++) {
      try {
        const res = await fetch(`${this.o.stationUrl}${gameApiPaths.result(sessionId)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ outcome, score }),
          signal: AbortSignal.timeout(2000),
        });
        if (res.status === 200) return GameResultResponseSchema.parse(await res.json());
        if (res.status >= 400 && res.status < 500) {
          this.o.log.warn(
            { sessionId, status: res.status, body: await res.text() },
            "result refused",
          );
          return null;
        }
      } catch (err) {
        this.o.log.warn({ err: String(err), attempt }, "result not delivered, retrying");
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    return null;
  }

  // -------------------------------------------------------------------------------------------
  // Helpers

  private setPhase(phase: TvState["phase"]): void {
    this.tv.phase = phase;
    if (phase === "attract") {
      this.tv.player = null;
      this.tv.retry = false;
    }
  }

  private showStripForPhase(): void {
    if (this.run) void this.o.plasma.send({ type: "idle" });
    else void this.o.plasma.send({ type: "attract", pattern: ATTRACT_PATTERN });
  }

  private sendIdleAfter(ms: number): void {
    this.clearIdleTimer();
    if (ms <= 0) {
      void this.o.plasma.send({ type: "idle" });
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      void this.o.plasma.send({ type: "idle" });
    }, ms);
  }

  private endRun(): void {
    this.clearTimer();
    this.clearIdleTimer();
    this.run = null;
  }

  private after(ms: number, fn: () => void): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      fn();
    }, ms);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private clearShowTimer(): void {
    if (this.showTimer) clearTimeout(this.showTimer);
    this.showTimer = null;
  }
}
