/**
 * The Precision game process. It polls the station server's game API like any game would:
 *
 *   GET /game/session (every 500 ms) → POST start → tutorial → countdown → random pause → LAUNCH → judge
 *   → POST result → result and leaderboard on the TV → attract
 *
 * - The press is judged against `target = launch + calibration offset + distance / speed`
 *   (`judge.ts`), using the kernel timestamp of the press.
 * - A game opens with a short "how to play" animation on the TV (`TUTORIAL_MS`); the strip keeps
 *   playing its demo game meanwhile.
 * - A game is `TRIES` tries (3), each with its own countdown, zone place and launch. The best
 *   (lowest) score of the tries is the result. The top LEDs flash the countdown.
 * - A press before the light is moving is ignored: it does not use up the try. No press before
 *   the light has left the strip is a miss. With no scored try, the result is the last try's
 *   outcome.
 * - Between tries the strip flashes that try's result and presses are ignored (`TRY_RESULT_MS`).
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
import {
  judgePress,
  missDeadlineNs,
  randomPauseMs,
  randomZoneStartLed,
  STRIP,
  type StripGeometry,
} from "./judge.ts";
import type { PlasmaLink } from "./plasma.ts";

export const POLL_MS = 500;
/** Tries per game; the best one is the score. */
export const TRIES = 3;
/** How long the "how to play" animation shows before the first try. The same as the 3 s of
 * `tut-` animations in precision/display/display.css. */
export const TUTORIAL_MS = 3000;
/** How long a try's result shows before the next try (the firmware's flash lasts 1.2 s). */
export const TRY_RESULT_MS = 2500;
/**
 * How long the zone takes to slide to a try's place, before the countdown starts. The same as
 * `ZONE_MOVE_US` in precision/firmware/logic.py.
 */
export const ZONE_MOVE_MS = 1000;
/** The countdown flashes this many times on the strip (3, 2, 1). */
const COUNT_BEATS = 3;
/** The button reader reports a press after its lockout; the miss timer waits that long too. */
export const PRESS_REPORT_GRACE_MS = LOCKOUT_MS + 20;
const ATTRACT_PATTERN = 1;

/** What the TV page shows. */
export interface TvState {
  phase: "attract" | "tutorial" | "countdown" | "watch" | "result" | "leaderboard";
  player: string | null;
  /** Time left in the countdown, while `phase` is `countdown`. */
  countdownLeftMs: number | null;
  /**
   * Time until the light drops, from the end of the countdown on (negative once it has dropped).
   * The page starts the drop sound from this, so the sound does not wait for a poll.
   */
  launchInMs: number | null;
  /** The try being played (from 1) and how many there are. */
  attempt: number;
  attempts: number;
  /** The score of each finished try, in order; null for too early or missed. */
  tries: (number | null)[];
  result: {
    outcome: Outcome;
    score: number | null;
    rank: number | null;
  } | null;
  /** Today's top 10 from the station. */
  leaderboard: LeaderboardEntry[];
  highlightEntryId: string | null;
  stationReachable: boolean;
  /** The station's `displayRotationDeg` setting: the TV page turns itself this far clockwise. */
  rotationDeg: number;
}

interface Run {
  sessionId: string;
  player: string;
  settings: PrecisionSettings;
  attempt: number;
  /** `between`: a try's result is showing and presses are ignored. */
  phase: "countdown" | "pause" | "launching" | "running" | "between" | "posting";
  countdownEndsAt: number;
  /** When the light drops (`Date.now()` clock), set when the countdown ends. */
  launchAt: number | null;
  launchNs: bigint | null;
  deadlineNs: bigint | null;
  scores: (number | null)[];
  /** Where this attempt's zone starts, counted up from the bottom LED. */
  zoneStartLed: number;
}

export interface PrecisionGameOptions {
  stationUrl: string;
  button: Button;
  plasma: PlasmaLink;
  log: Logger;
  geometry?: StripGeometry;
  random?: () => number;
  pollMs?: number;
  tries?: number;
  tryResultMs?: number;
  zoneMoveMs?: number;
  tutorialMs?: number;
}

export class PrecisionGame {
  private run: Run | null = null;
  private tv: TvState = {
    phase: "attract",
    player: null,
    countdownLeftMs: null,
    launchInMs: null,
    attempt: 1,
    attempts: TRIES,
    tries: [],
    result: null,
    leaderboard: [],
    highlightEntryId: null,
    stationReachable: false,
    rotationDeg: 0,
  };
  /** Sessions this game has finished or been refused; never started again. */
  private readonly done = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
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
      tries: TRIES,
      tryResultMs: TRY_RESULT_MS,
      zoneMoveMs: ZONE_MOVE_MS,
      tutorialMs: TUTORIAL_MS,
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
    for (const t of [this.timer, this.showTimer, this.pollTimer]) {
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
    const waiting = run?.phase === "pause" || run?.phase === "launching" || run?.phase === "running";
    const launchInMs = waiting && run.launchAt !== null ? run.launchAt - Date.now() : null;
    return { ...this.tv, countdownLeftMs: null, launchInMs };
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
      if (body.settings?.station === "precision") {
        this.tv.rotationDeg = body.settings.displayRotationDeg ?? 0;
      }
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
      // "between": presses are ignored during the tutorial.
      phase: "between",
      countdownEndsAt: 0,
      launchAt: null,
      launchNs: null,
      deadlineNs: null,
      scores: [],
      zoneStartLed: 0,
    };
    this.tv.player = player;
    this.tv.highlightEntryId = null;
    this.tv.attempts = this.o.tries;
    this.tv.tries = [];
    const run = this.run;
    this.setPhase("tutorial");
    this.after(this.o.tutorialMs, () => this.beginAttempt(run));
  }

  // -------------------------------------------------------------------------------------------
  // The game

  /** The zone slides to a new place for this try; the countdown starts once it is there. */
  private beginAttempt(run: Run): void {
    // "between": a press while the zone moves is ignored, and no countdown flash is sent yet.
    run.phase = "between";
    run.launchNs = null;
    run.deadlineNs = null;
    run.zoneStartLed = randomZoneStartLed(this.o.geometry, run.settings.zoneMm, this.o.random);
    this.sendIdle();
    this.after(this.o.zoneMoveMs, () => this.beginCountdown(run));
  }

  private beginCountdown(run: Run): void {
    run.phase = "countdown";
    run.countdownEndsAt = Date.now() + run.settings.countdownMs;
    this.tv.attempt = run.attempt;
    this.tv.result = null;
    this.setPhase("countdown");
    // IDLE also tells the firmware to collect garbage before the run.
    this.sendIdle();
    this.after(run.settings.countdownMs, () => {
      run.phase = "pause";
      this.setPhase("watch");
      const pauseMs = randomPauseMs(run.settings, this.o.random);
      run.launchAt = Date.now() + pauseMs;
      this.after(pauseMs, () => void this.launch(run));
    });
  }

  private async launch(run: Run): Promise<void> {
    run.phase = "launching";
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
    this.after(Math.max(0, waitMs), () => this.endTry(run, "missed", null));
  }

  private onButton(event: ButtonEvent): void {
    const run = this.run;
    if (event.type !== "press" || !run) return;
    // A press before the light is moving (countdown, pause, between tries) is ignored.
    if (run.phase !== "running") return;

    if (run.deadlineNs !== null && event.tsNs > run.deadlineNs) {
      this.endTry(run, "missed", null);
      return;
    }
    const judgement = judgePress(
      event.tsNs,
      run.launchNs,
      run.settings,
      this.o.geometry,
      run.zoneStartLed,
    );
    // Not scored: the press was timestamped just before launch, so it is ignored too.
    if (judgement.outcome === "scored") this.endTry(run, "scored", judgement.errorMs);
  }

  /** One try is over: show it and start the next, or finish the game with the best try. */
  private endTry(run: Run, outcome: Outcome, score: number | null): void {
    if (this.run !== run || run.phase === "posting" || run.phase === "between") return;
    this.clearTimer();
    run.scores.push(score);
    this.tv.tries = [...run.scores];
    const last = run.attempt >= this.o.tries;
    const scored = run.scores.filter((s): s is number => s !== null);
    const best = scored.length > 0 ? Math.min(...scored) : null;
    const finish = () => void this.finish(run, best === null ? outcome : "scored", best);
    // The last try is the game's result when it is the best one (or nothing scored at all).
    if (last && score === best) {
      finish();
      return;
    }
    // Otherwise the player first sees how this try went: a last try that was missed or worse
    // than an earlier one must not flash the colour of the best try as if it were its own.
    run.phase = "between";
    void this.o.plasma.send({ type: "result", errorMs: score });
    this.tv.result = { outcome, score, rank: null };
    this.setPhase("result");
    this.after(this.o.tryResultMs, () => {
      if (last) {
        finish();
        return;
      }
      run.attempt += 1;
      this.beginAttempt(run);
    });
  }

  private async finish(run: Run, outcome: Outcome, score: number | null): Promise<void> {
    if (this.run !== run || run.phase === "posting") return;
    this.clearTimer();
    run.phase = "posting";
    void this.o.plasma.send({ type: "result", errorMs: score });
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
    }
  }

  private showStripForPhase(): void {
    if (this.run) this.sendIdle();
    else void this.o.plasma.send({ type: "attract", pattern: ATTRACT_PATTERN });
  }

  /** The zone at this try's place, and the countdown flash for as long as the countdown has left. */
  private sendIdle(): void {
    const run = this.run;
    if (run) void this.o.plasma.send({ type: "zone", startLed: run.zoneStartLed });
    void this.o.plasma.send({ type: "idle" });
    if (!run || run.phase !== "countdown") return;
    const leftMs = run.countdownEndsAt - Date.now();
    if (leftMs <= 0) return;
    void this.o.plasma.send({
      type: "count",
      leftMs,
      beatMs: run.settings.countdownMs / COUNT_BEATS,
    });
  }

  private endRun(): void {
    this.clearTimer();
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

  private clearShowTimer(): void {
    if (this.showTimer) clearTimeout(this.showTimer);
    this.showTimer = null;
  }
}
