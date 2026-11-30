/**
 * A mock of the Rally Unity game, for demos and tests on any machine without Unity. It uses the
 * station's game API (`gameApiPaths` in `@haier/shared`) exactly as the C# `StationPoller` does:
 *
 * - polls `GET /game/session` every 500 ms in every phase (which also tells the station the
 *   game is alive), with a gentle backoff (0.5, 1, 2, then 5 s) while the station is down, and
 *   2 s request timeouts;
 * - starts a new session with `POST /game/session/{id}/start` (409: stays in attract mode). After
 *   a crash, the session it was playing is offered again and played again from the start;
 * - stops the rally and goes back to attract mode when the session it is playing disappears from
 *   the poll, or another one replaces it (the docent aborted);
 * - plays the scene flow attract → countdown → playing → result → leaderboard → attract, with a
 *   simulated player whose step rate fades with fatigue. Simulated presses go through the same
 *   `StepCounter` and `RallyDifficulty` rules as the real game;
 * - saves each result (in memory, or in a JSON file like Unity's `pending.json`) before posting
 *   it, and retries on network errors and 5xx until a 200 (saved). Any 4xx is final: the
 *   result is dropped (409: the docent aborted; 404 or 400: the station can never take it).
 *
 * `speed` runs the game faster than real time (tests use 50); scores are game time.
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  GameErrorSchema,
  type GameResultResponse,
  GameResultResponseSchema,
  type GameSession,
  GameSessionResponseSchema,
  GameStartResponseSchema,
  gameApiPaths,
  type LeaderboardEntry,
  type RallySettings,
  UuidSchema,
} from "@haier/shared";
import { RALLY_DEFAULTS } from "@haier/station-server";
import { z } from "zod";
import {
  DEFAULT_MIN_STEP_GAP_MS,
  RallyDifficulty,
  type RallyEnd,
  SIMULTANEOUS_MS,
  StepCounter,
} from "../src/rules.ts";

/** A result saved locally until the station answers 200 (saved) or 409 (aborted). */
export const PendingResultSchema = z.object({
  sessionId: UuidSchema,
  score: z.number().nonnegative(),
  outcome: z.enum(["too_slow", "cap"]),
});
export type PendingResult = z.infer<typeof PendingResultSchema>;

/** A session with Rally settings. */
export type RallySession = GameSession & { settings: RallySettings };

export type MockPhase = "attract" | "countdown" | "playing" | "result" | "leaderboard";

/** How the simulated player runs: a peak step rate that fades by `fatigueHzPerS` every second. */
export interface SimPlayer {
  peakHz: number;
  fatigueHzPerS: number;
}

/** Panels as the real pad numbers them (0 left, 1 down, 2 up, 3 right). */
const LEFT = 0;
const RIGHT = 3;
const TICK_MS = 25;
const DEFAULT_BACKOFF_MS = [500, 1000, 2000, 5000];

export interface MockUnityOptions {
  /** Default `http://127.0.0.1:8080`. */
  baseUrl?: string;
  /** Game time runs this many times faster than real time. Default 1. */
  speed?: number;
  /** The simulated player for each rally. Default: a random fit-ish adult. */
  player?: SimPlayer | ((displayName: string) => SimPlayer);
  /** Seed for the random player and step jitter. */
  seed?: number;
  /** Keeps unsaved results in this JSON file. Null keeps them in memory. */
  pendingFile?: string | null;
  /** Poll interval. Default 500. */
  pollMs?: number;
  /** Waits after a failed request. Default 0.5, 1, 2, then 5 s. */
  backoffMs?: number[];
  /** Default 2000. */
  requestTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface MockUnityEvents {
  phase: [MockPhase];
  /** `POST start` answered 200: the countdown is on. True if the station had already started it. */
  started: [RallySession, boolean];
  /** `POST start` answered 409: the session was aborted. */
  rejected: [string];
  /** The session being played left the poll (the docent aborted): back to attract mode. */
  aborted: [string];
  /** The rally ended and its result was saved locally. */
  finished: [PendingResult];
  /** `POST result` answered 200. */
  resultSaved: [PendingResult, GameResultResponse];
  /** `POST result` answered 4xx (409: the docent aborted); the result is dropped. */
  resultDropped: [PendingResult, number];
  /** Every request: method, path, and the HTTP status (null if the station did not answer). */
  request: [string, string, number | null];
}

interface Rally {
  session: RallySession;
  player: SimPlayer;
  elapsedMs: number;
  counter: StepCounter;
  difficulty: RallyDifficulty;
  nextStepAt: number;
  nextPanel: number;
}

/** A small deterministic random generator (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class MockUnity extends EventEmitter<MockUnityEvents> {
  readonly baseUrl: string;
  phase: MockPhase = "attract";
  /** Today's board: from the poll, and from the result response. */
  leaderboard: LeaderboardEntry[] = [];
  /** Whether the last request got an answer. */
  stationReachable = false;

  private readonly options: MockUnityOptions;
  private readonly speed: number;
  private readonly random: () => number;
  private pending: PendingResult[];
  private running = false;
  private ticker: NodeJS.Timeout | null = null;
  private failures = 0;
  private phaseLeftMs = 0;
  private settings: RallySettings = RALLY_DEFAULTS;
  private countdownFor: RallySession | null = null;
  private rally: Rally | null = null;
  /** Sessions already started or rejected, so a stale poll never starts one twice. */
  private readonly handled = new Set<string>();

  constructor(options: MockUnityOptions = {}) {
    super();
    this.options = options;
    this.baseUrl = (options.baseUrl ?? "http://127.0.0.1:8080").replace(/\/+$/, "");
    this.speed = options.speed ?? 1;
    this.random = seeded(options.seed ?? Date.now());
    this.pending = this.loadPending();
    for (const p of this.pending) this.handled.add(p.sessionId);
  }

  /** Starts polling and the game loop. */
  start(): this {
    if (this.running) return this;
    this.running = true;
    this.ticker = setInterval(() => this.tick(), TICK_MS);
    void this.pollLoop();
    return this;
  }

  /** Stops. Unsaved results stay in the pending file, if there is one. */
  stop(): void {
    this.running = false;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  /** Simulates Unity crashing: it stops, and the rally in progress is lost. */
  crash(): void {
    this.stop();
    this.rally = null;
    this.countdownFor = null;
    this.setPhase("attract");
  }

  /** Results saved locally and not yet answered with 200 or a 4xx. */
  pendingResults(): PendingResult[] {
    return [...this.pending];
  }

  /** Resolves with the first event of this kind that matches, or rejects after `timeoutMs`. */
  waitFor<K extends keyof MockUnityEvents>(
    event: K,
    predicate: (...args: MockUnityEvents[K]) => boolean = () => true,
    timeoutMs = 5000,
  ): Promise<MockUnityEvents[K]> {
    return new Promise((resolve, reject) => {
      const listener = (...args: MockUnityEvents[K]) => {
        if (!predicate(...args)) return;
        cleanup();
        resolve(args);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`mock Unity: timed out waiting for ${String(event)}`));
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        this.off(event, listener as never);
      };
      this.on(event, listener as never);
    });
  }

  // -------------------------------------------------------------------------------------------
  // HTTP

  private async request(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: unknown } | null> {
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? null : JSON.stringify(body),
        signal: AbortSignal.timeout(this.options.requestTimeoutMs ?? 2000),
      });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      this.stationReachable = true;
      this.emit("request", method, path, res.status);
      return { status: res.status, json };
    } catch {
      this.stationReachable = false;
      this.emit("request", method, path, null);
      return null;
    }
  }

  /** Each pass: send the oldest saved result, if any, then poll for the session. */
  private async pollLoop(): Promise<void> {
    while (this.running) {
      const first = this.pending[0];
      let ok = first ? await this.postResult(first) : true;
      if (this.running) ok = (await this.pollSession()) && ok;
      if (!this.running) break;
      if (ok) {
        this.failures = 0;
        await sleep(this.options.pollMs ?? 500);
      } else {
        const backoff = this.options.backoffMs ?? DEFAULT_BACKOFF_MS;
        await sleep(backoff[Math.min(this.failures, backoff.length - 1)] ?? 5000);
        this.failures++;
      }
    }
  }

  /** The session in the countdown or the rally, if any. */
  private playingId(): string | null {
    return this.rally?.session.id ?? this.countdownFor?.id ?? null;
  }

  /** Returns false if the station did not answer usefully, so the loop backs off. */
  private async pollSession(): Promise<boolean> {
    const res = await this.request("GET", gameApiPaths.session);
    if (res?.status !== 200) return false;
    const parsed = GameSessionResponseSchema.safeParse(res.json);
    if (!parsed.success) {
      this.log(`bad /game/session response: ${parsed.error.message}`);
      return false;
    }
    this.leaderboard = parsed.data.leaderboard;
    const offered = parsed.data.session;

    // The session being played is gone, or replaced: the docent aborted it.
    const playing = this.playingId();
    if (playing && offered?.id !== playing) {
      this.log("the docent aborted the rally");
      this.rally = null;
      this.countdownFor = null;
      this.setPhase("attract");
      this.emit("aborted", playing);
    }

    // The station keeps offering a session while it is playing; it is started only once.
    if (!offered || this.handled.has(offered.id) || this.playingId()) return true;
    if (offered.settings.station !== "rally") {
      this.log("ignoring a session for another station");
      return true;
    }
    const session: RallySession = { ...offered, settings: offered.settings };

    const start = await this.request("POST", gameApiPaths.start(encodeURIComponent(session.id)));
    if (!start) return false;
    if (start.status === 409) {
      this.handled.add(session.id);
      this.log(`session for ${session.player.displayName} was aborted`);
      this.emit("rejected", session.id);
      return true;
    }
    if (start.status !== 200) return false;
    const alreadyStarted =
      GameStartResponseSchema.safeParse(start.json).data?.alreadyStarted ?? false;
    this.handled.add(session.id);
    this.settings = session.settings;
    this.countdownFor = session;
    this.log(
      `next up: ${session.player.displayName}${alreadyStarted ? " (again, after a restart)" : ""}`,
    );
    this.emit("started", session, alreadyStarted);
    this.setPhase("countdown", session.settings.countdownMs);
    return true;
  }

  /** Returns false on a network error or a 5xx, so the result is tried again. */
  private async postResult(result: PendingResult): Promise<boolean> {
    const { sessionId, score, outcome } = result;
    const res = await this.request("POST", gameApiPaths.result(encodeURIComponent(sessionId)), {
      score,
      outcome,
    });
    if (!res || res.status >= 500) return false;
    this.removePending(sessionId);
    if (res.status !== 200) {
      const reason = GameErrorSchema.safeParse(res.json).data?.reason ?? "";
      this.log(`result dropped: ${res.status} ${reason}`);
      this.emit("resultDropped", result, res.status);
      return true;
    }
    const parsed = GameResultResponseSchema.safeParse(res.json);
    if (parsed.success) {
      this.leaderboard = parsed.data.leaderboard;
      this.log(`result saved, rank ${parsed.data.rank ?? "-"}`);
      this.emit("resultSaved", result, parsed.data);
    } else {
      this.log(`result saved; unexpected response: ${parsed.error.message}`);
    }
    return true;
  }

  // -------------------------------------------------------------------------------------------
  // The game loop

  private tick(): void {
    const gameMs = TICK_MS * this.speed;
    switch (this.phase) {
      case "countdown":
        this.phaseLeftMs -= gameMs;
        if (this.phaseLeftMs <= 0 && this.countdownFor) this.beginRally(this.countdownFor);
        break;
      case "playing":
        this.advanceRally(gameMs);
        break;
      case "result":
        this.phaseLeftMs -= gameMs;
        if (this.phaseLeftMs <= 0) this.setPhase("leaderboard", this.settings.leaderboardMs);
        break;
      case "leaderboard":
        this.phaseLeftMs -= gameMs;
        if (this.phaseLeftMs <= 0) this.setPhase("attract");
        break;
      case "attract":
        break;
    }
  }

  private playerFor(displayName: string): SimPlayer {
    const option = this.options.player;
    if (typeof option === "function") return option(displayName);
    if (option) return option;
    return { peakHz: 5 + this.random() * 4, fatigueHzPerS: 0.02 + this.random() * 0.08 };
  }

  private beginRally(session: RallySession): void {
    const s = session.settings;
    this.countdownFor = null;
    this.rally = {
      session,
      player: this.playerFor(session.player.displayName),
      elapsedMs: 0,
      counter: new StepCounter({
        lockoutMs: s.panelLockoutMs,
        simultaneousMs: SIMULTANEOUS_MS,
        minGapMs: s.minStepGapMs ?? DEFAULT_MIN_STEP_GAP_MS,
        windowMs: s.rateWindowMs,
      }),
      difficulty: new RallyDifficulty(s),
      nextStepAt: 150,
      nextPanel: LEFT,
    };
    this.log(`rally: ${session.player.displayName}`);
    this.setPhase("playing");
  }

  private advanceRally(gameMs: number): void {
    const r = this.rally;
    if (!r) return;
    const end = r.elapsedMs + gameMs;
    while (r.elapsedMs < end) {
      r.elapsedMs = Math.min(end, r.elapsedMs + TICK_MS);
      this.simulateSteps(r);
      const tick = r.difficulty.update(r.elapsedMs, r.counter.rate(r.elapsedMs));
      if (tick.ended) {
        this.finishRally(r, tick.ended);
        return;
      }
    }
  }

  /** Presses panels up to the current time at the player's rate, alternating left and right. */
  private simulateSteps(r: Rally): void {
    while (r.nextStepAt <= r.elapsedMs) {
      const t = r.nextStepAt;
      r.counter.press(r.nextPanel, t);
      // Now and then a foot taps the same panel twice; it must not count.
      if (this.random() < 0.05) r.counter.press(r.nextPanel, t + 90);
      r.nextPanel = r.nextPanel === LEFT ? RIGHT : LEFT;
      const capacity = r.player.peakHz - (r.player.fatigueHzPerS * t) / 1000;
      const target = Math.max(0.5, Math.min(capacity, r.difficulty.required(t) + 0.75));
      r.nextStepAt = t + (1000 / target) * (0.9 + this.random() * 0.2);
    }
  }

  private finishRally(r: Rally, outcome: RallyEnd): void {
    const result: PendingResult = {
      sessionId: r.session.id,
      score: r.difficulty.durationMs(r.elapsedMs),
      outcome,
    };
    this.rally = null;
    // Saved before it is sent, so a crash or a station restart cannot lose it.
    this.pending.push(result);
    this.savePending();
    const seconds = (result.score / 1000).toFixed(1);
    this.log(`rally over: ${seconds} s, ${r.counter.steps} steps (${outcome})`);
    this.emit("finished", result);
    this.setPhase("result", this.settings.resultMs);
  }

  private setPhase(phase: MockPhase, durationMs = 0): void {
    this.phaseLeftMs = durationMs;
    if (this.phase === phase) return;
    this.phase = phase;
    this.emit("phase", phase);
  }

  // -------------------------------------------------------------------------------------------
  // Pending results file

  private removePending(sessionId: string): void {
    this.pending = this.pending.filter((p) => p.sessionId !== sessionId);
    this.savePending();
  }

  private loadPending(): PendingResult[] {
    const file = this.options.pendingFile;
    if (!file || !existsSync(file)) return [];
    try {
      return z.array(PendingResultSchema).parse(JSON.parse(readFileSync(file, "utf8")));
    } catch (err) {
      this.log(`ignoring unreadable ${file}: ${String(err)}`);
      return [];
    }
  }

  private savePending(): void {
    const file = this.options.pendingFile;
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.pending, null, 2)}\n`);
    renameSync(tmp, file);
  }

  private log(line: string): void {
    this.options.log?.(`[mock unity] ${line}`);
  }
}
