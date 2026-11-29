/** Small timer helpers used by the kiosk. They use the global `setTimeout`, so fake timers work. */

export interface IdleTimerOptions {
  /** No activity for this long fires `onWarn`. */
  idleMs: number;
  /** After the warning, this long without activity fires `onExpire`. */
  countdownMs: number;
  onWarn: () => void;
  onExpire: () => void;
}

export interface IdleTimer {
  /** Records activity: restarts the idle clock and cancels any warning countdown. */
  poke(): void;
  stop(): void;
  readonly warning: boolean;
}

/** "Still playing?" / "Need more time?": warn after `idleMs`, then expire after `countdownMs`. */
export function createIdleTimer(options: IdleTimerOptions): IdleTimer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let warning = false;
  let stopped = false;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const arm = () => {
    clear();
    warning = false;
    timer = setTimeout(() => {
      warning = true;
      options.onWarn();
      timer = setTimeout(() => {
        timer = null;
        stopped = true;
        options.onExpire();
      }, options.countdownMs);
    }, options.idleMs);
  };

  arm();
  return {
    poke() {
      if (!stopped) arm();
    },
    stop() {
      stopped = true;
      clear();
    },
    get warning() {
      return warning;
    },
  };
}

export interface TapCounterOptions {
  taps: number;
  windowMs: number;
  now?: () => number;
}

/** Counts taps; `tap()` returns true on the `taps`-th tap within `windowMs`, then starts over. */
export function createTapCounter(options: TapCounterOptions): { tap(): boolean } {
  const now = options.now ?? Date.now;
  let times: number[] = [];
  return {
    tap() {
      const t = now();
      times = times.filter((x) => t - x < options.windowMs);
      times.push(t);
      if (times.length >= options.taps) {
        times = [];
        return true;
      }
      return false;
    },
  };
}
