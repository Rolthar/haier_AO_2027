"""Pure logic for the Precision LED firmware: command parsing, motion, the current cap and the
animations. No hardware imports, so it runs (and is tested) on desktop Python as well as on the
Plasma 2350's MicroPython.

Geometry matches precision/src/judge.ts: 288 LEDs at 144 per metre, LED 0 at the bottom (the
strip's input end). A run starts at the top LED and moves down at the commanded speed. The target
zone is drawn as `zone_leds(zone_mm)` LEDs upward from the LED given by `ZONE` (0, the bottom,
until the Pi sends one); the Pi's perfect hit is the centre of exactly those LEDs.

Everything per frame is small-integer maths (under 2**30, so MicroPython never allocates): times
are microsecond differences from the moment a mode began, taken with the board's wrapping tick
counter, and the light moves one LED every `us_per_led` microseconds.
"""

NUM_LEDS = 288
LEDS_PER_M = 144

# APA102 global brightness is 0..31. This cap holds whatever the Pi sends.
MAX_BRIGHTNESS = 16
# The strip supply is 6 A; the plan caps the LEDs at about 2.5 A.
CURRENT_LIMIT_MA = 2500
# One colour channel at 255 and global brightness 31 draws about 20 mA.
MA_PER_CHANNEL = 20
# Each LED draws about 1 mA even when dark.
IDLE_MA_PER_LED = 1
# The cap scale is a fraction of SCALE_ONE (fixed point, 10 bits).
SCALE_ONE = 1024

HB_TIMEOUT_US = 2000000
# Long-running patterns restart their phase this often, so time differences stay small.
REBASE_US = 60000000
MAX_LINE = 64

BLACK = (0, 0, 0)
WHITE = (255, 255, 255)
ZONE_COLOUR = (120, 0, 0)
# The zone while the light is passing over it: a lighter red, held steady (no swell). The LED
# just below the light goes dark there, so the white light stands out against it.
ZONE_PASS_COLOUR = (230, 45, 30)
ATTRACT_COLOUR = (20, 80, 255)
TAIL = ((120, 120, 120), (50, 50, 50), (15, 15, 15))
# The zone swells gently while it waits for a hit: from full down to ZONE_PULSE_MIN / 255 and
# back, once every ZONE_PULSE_US (which must divide REBASE_US, so the swell never jumps).
ZONE_PULSE_MIN = 60
# During a run the swell moves in steps of this many (of 255), about one every 25 ms.
ZONE_RUN_STEP = 16
# When the Pi moves the zone (`ZONE`), it slides to its new place over this long.
ZONE_MOVE_US = 1000000
# The zone is brightest at its centre, the perfect hit, and fades evenly to ZONE_EDGE / 255 at
# both ends.
ZONE_EDGE = 90
ZONE_PULSE_US = 600000
# `ATTRACT 1` is the demo: a pretend game on a loop, sped up. Each round is a quick countdown,
# the light falling one LED every DEMO_STEP_US, and the result shown for DEMO_RESULT_US. The
# pretend player stops the light this many ms early, round after round.
# One of each grade that lands in the zone: green, orange, gold. No red round: the demo never
# shows a complete miss.
DEMO_SCORES = (25, 120, 2)
# The first LED of the demo's zone in each of those rounds.
DEMO_ZONES = (150, 80, 190)
DEMO_BEATS = 3
DEMO_BEAT_US = 350000
DEMO_STEP_US = 1500
DEMO_RESULT_US = 2500000
# `ATTRACT 2` to `ATTRACT 9` hold one pattern. Their frames are drawn at most every
# ATTRACT_FRAME_US: they repaint the whole strip, and nothing is being timed while they run.
# Patterns that light every LED. Through the renderer they reach about 9 frames a second on the
# board, so `Show.tick` paints them straight to the strip instead (`paint_full`). That skips the
# current cap, so their brightness (FULL_LEVEL) is chosen to stay under it; a test checks this.
FULL_PATTERNS = (4, 5, 8, 9)
FULL_LEVEL = 150
ATTRACT_FRAME_US = 20000
RESULT_FLASH_US = 1200000
RESULT_BLINK_US = 200000
# A hit this close (in ms) is perfect: a gold zone and rainbow waves.
PERFECT_MS = 3
# Up to GREEN_MS off is green and up to ORANGE_MS orange. Anything further is red, like a miss.
GREEN_MS = 40
ORANGE_MS = 200
# The burst after a hit: waves run out from the zone both ways. One row per grade, best first:
# (worst error in ms, waves, how far they reach in LEDs). A perfect hit's waves are rainbow,
# the others are the grade's own colour. A red result has no burst.
BURSTS = ((PERFECT_MS, 4, NUM_LEDS), (GREEN_MS, 3, 160), (ORANGE_MS, 2, 80))
BURST_US_PER_LED = 5000
BURST_GAP_US = 350000
BURST_TAIL = 24


# ---------------------------------------------------------------------------------------------
# Commands


def parse_command(line):
    """Parses one command line. Returns a tuple such as ("LAUNCH", 3000, 150), or None if the line
    is not a valid command (wrong name, wrong number of arguments, or out of range)."""
    parts = line.strip().split()
    if not parts:
        return None
    name = parts[0].upper()
    args = parts[1:]
    try:
        values = [int(a) for a in args]
    except ValueError:
        return None
    if name == "LAUNCH" and len(values) == 2:
        speed_mm_s, zone_mm = values
        if 1 <= speed_mm_s <= 100000 and 1 <= zone_mm <= 2000:
            return ("LAUNCH", speed_mm_s, zone_mm)
    elif name == "ATTRACT" and len(values) == 1:
        if 0 <= values[0] <= 9:
            return ("ATTRACT", values[0])
    elif name == "RESULT" and len(values) == 1:
        if -1 <= values[0] <= 99999:
            return ("RESULT", values[0])
    elif name == "COUNT" and len(values) == 2:
        if 1 <= values[0] <= 60000 and 1 <= values[1] <= 60000:
            return ("COUNT", values[0], values[1])
    elif name == "ZONE" and len(values) == 1:
        if 0 <= values[0] < NUM_LEDS:
            return ("ZONE", values[0])
    elif name in ("IDLE", "HB", "STATS") and not values:
        return (name,)
    return None


class LineReader:
    """Collects bytes (ints 0..255) into lines. Over-long lines and non-text are dropped, so
    noise cannot grow memory."""

    def __init__(self):
        self.buf = bytearray()
        self.overflow = False

    def feed(self, byte):
        """Feeds one byte. Returns a complete line as str, or None."""
        if byte in (10, 13):
            line, overflow = self.buf, self.overflow
            self.buf, self.overflow = bytearray(), False
            if overflow or not line:
                return None
            try:
                return bytes(line).decode()
            except UnicodeError:
                return None
        if len(self.buf) >= MAX_LINE:
            self.overflow = True
        else:
            self.buf.append(byte)
        return None


# ---------------------------------------------------------------------------------------------
# Motion


def us_per_led(speed_mm_s):
    """Microseconds for the light to move one LED (1e9 / (mm/s * LEDs per m)), at least 1."""
    return max(1, (1000000000 + speed_mm_s * LEDS_PER_M // 2) // (speed_mm_s * LEDS_PER_M))


def light_index(elapsed_us, step_us):
    """The LED the light is on `elapsed_us` after launch, or None once it has run off the bottom.
    It starts on the top LED and moves down one LED every `step_us`."""
    index = NUM_LEDS - 1 - (elapsed_us + step_us // 2) // step_us
    return index if index >= 0 else None


def zone_leds(zone_mm):
    """How many LEDs from the bottom make up the zone (LED i sits at i * pitch). Same as
    `zoneLeds` in judge.ts."""
    count = -(-zone_mm * LEDS_PER_M // 1000)  # ceil
    return max(1, min(NUM_LEDS, count))


def slide(a, b, d, span):
    """The place between a and b, `d` of `span` into a slide: slow away, fast through the
    middle, slow to a stop."""
    f = d * 256 // span
    eased = f * f * (768 - 2 * f) // 65536
    return a + (b - a) * eased // 256


def zone_gradient(colour, n):
    """The colours of a zone of n LEDs, bottom first: `colour` at the centre, fading evenly to
    ZONE_EDGE / 255 of it at both ends."""
    if n < 2:
        return [colour] * n
    # Distance from the centre in half LEDs, 0 or 1 at the middle and n - 1 at each end.
    return [dim(colour, 255 - abs(2 * k - (n - 1)) * (255 - ZONE_EDGE) // (n - 1)) for k in range(n)]


# ---------------------------------------------------------------------------------------------
# Current cap


def current_ma(channel_sum, brightness):
    """Estimated strip current for a frame whose r + g + b values add up to channel_sum."""
    return NUM_LEDS * IDLE_MA_PER_LED + channel_sum * MA_PER_CHANNEL * brightness / (255 * 31)


def cap_scale(channel_sum, brightness):
    """The fraction of SCALE_ONE that all colours are multiplied by to keep the frame under the
    current cap. Integer maths, rounded down, so the cap always holds."""
    # Both sides in units of 1 / (255 * 31) mA.
    allowed = (CURRENT_LIMIT_MA - NUM_LEDS * IDLE_MA_PER_LED) * 255 * 31
    draw = channel_sum * MA_PER_CHANNEL * brightness
    if draw <= allowed:
        return SCALE_ONE
    return allowed // ((draw + SCALE_ONE - 1) // SCALE_ONE)


class Renderer:
    """Holds the wanted frame and the frame on the strip. `flush` returns only the pixels that
    must be written, already scaled for the current cap."""

    def __init__(self, n=NUM_LEDS, brightness=MAX_BRIGHTNESS):
        self.n = n
        self.brightness = max(0, min(brightness, MAX_BRIGHTNESS))
        self.want = [BLACK] * n
        self.shown = [BLACK] * n
        self.total = 0
        self.dirty = set()
        self.scale = SCALE_ONE

    def set(self, i, rgb):
        if 0 <= i < self.n and self.want[i] != rgb:
            old = self.want[i]
            self.total += rgb[0] + rgb[1] + rgb[2] - old[0] - old[1] - old[2]
            self.want[i] = rgb
            self.dirty.add(i)

    def flush(self):
        """Returns [(i, r, g, b), ...] to write to the strip."""
        scale = cap_scale(self.total, self.brightness)
        if scale != self.scale:
            self.scale = scale
            indices = [i for i in range(self.n) if self.want[i] != BLACK or self.shown[i] != BLACK]
        else:
            indices = sorted(self.dirty)
        self.dirty = set()
        writes = []
        for i in indices:
            r, g, b = self.want[i]
            out = (r * scale // SCALE_ONE, g * scale // SCALE_ONE, b * scale // SCALE_ONE)
            if out != self.shown[i]:
                self.shown[i] = out
                writes.append((i, out[0], out[1], out[2]))
        return writes

    def shown_current_ma(self):
        total = 0
        for r, g, b in self.shown:
            total += r + g + b
        return current_ma(total, self.brightness)


# ---------------------------------------------------------------------------------------------
# Show: what the strip should be doing


def _plain_diff(a, b):
    return a - b


class Show:
    """Turns commands and time into pixels. `tick` draws only the pixels whose colour changes.

    `now` values are tick counts; `diff(a, b)` is a - b on that counter (on the board,
    `time.ticks_diff` with `time.ticks_us`, which wraps)."""

    def __init__(self, renderer, diff=_plain_diff):
        self.r = renderer
        self.diff = diff
        self.mode = "blank"
        self.since = 0
        self.last_hb = None
        self.zone_mm = 150
        self.zone_start = 0
        # Where a sliding zone set off from and when (move_since is None once it has arrived).
        self.zone_from = 0
        self.move_since = None
        # Where the zone was last drawn, and where it was when the demo began.
        self.zone_shown = 0
        self.demo_from = 0
        self.count_us = 0
        self.beat_us = 1000000
        self.step_us = us_per_led(3000)
        self.pattern = 0
        self.result_ms = -1
        self.lit = {}
        # How far into its loop the demo was at the last rebase, and when attract last drew.
        self.demo_carry = 0
        self.last_draw = None
        # When the zone's swell began (None until the zone is first drawn).
        self.pulse_since = None
        # The zone's colours, LED by LED, for the colour `zone_key`.
        self.zone_key = None
        self.zone_cache = ()
        # True while a full pattern is painted straight to the strip, past the renderer.
        self.direct = False

    def command(self, cmd, now):
        """Applies a parsed command. Every valid command also counts as a heartbeat."""
        self.last_hb = now
        name = cmd[0]
        if name in ("HB", "STATS"):
            return
        if name == "ZONE":
            # Moves the zone only: the mode and its clock carry on.
            # It slides from wherever it was last drawn, which may be the demo's place.
            self.zone_from = self.zone_shown
            self.zone_start = cmd[1]
            self.move_since = now if cmd[1] != self.zone_shown else None
            return
        self.since = now
        self.last_draw = None
        self.demo_carry = 0
        if name == "LAUNCH":
            # The zone must be in its place for a run.
            self.move_since = None
            self.mode = "launch"
            self.step_us = us_per_led(cmd[1])
            self.zone_mm = cmd[2]
        elif name == "ATTRACT":
            self.demo_from = self.zone_shown
            self.pattern = cmd[1]
            self.mode = "attract" if cmd[1] else "blank"
        elif name == "RESULT":
            self.mode = "result"
            self.result_ms = cmd[1]
        elif name == "IDLE":
            self.mode = "idle"
        elif name == "COUNT":
            self.mode = "count"
            self.count_us = cmd[1] * 1000
            self.beat_us = cmd[2] * 1000

    def online(self, now):
        if self.last_hb is None:
            return False
        if self.diff(now, self.last_hb) > HB_TIMEOUT_US:
            # Forget it, so a much later (wrapped) difference cannot look recent.
            self.last_hb = None
            return False
        return True

    def frame(self, now):
        """The lit pixels for this moment, as {index: (r, g, b)}."""
        if not self.online(now):
            return {}
        mode = self.mode
        if mode == "blank":
            return {}
        t = self._clock(now)
        if mode == "attract":
            return self._demo(t, now) if self.pattern == 1 else self._attract(t)
        return self._game(mode, t, now, self._zone_first(now), self.result_ms, self.count_us,
                          self.beat_us, self.step_us)

    def _game(self, mode, t, now, first, result_ms, count_us, beat_us, step_us):
        """The pixels of one game mode ("idle", "count", "launch" or "result") `t` into it, with
        the zone drawn upward from LED `first`."""
        lit = {}
        self.zone_shown = first
        head = light_index(t, step_us) if mode == "launch" else None
        over_zone = head is not None and first <= head < first + zone_leds(self.zone_mm)
        if mode == "result":
            zone_colour = result_colour(result_ms)
            if t < RESULT_FLASH_US and (t // RESULT_BLINK_US) % 2 == 1:
                zone_colour = BLACK
            if result_ms >= 0:
                centre = first + zone_leds(self.zone_mm) // 2
                lit = result_burst(result_ms, t, centre)
        elif over_zone:
            zone_colour = ZONE_PASS_COLOUR
        else:
            level = self._pulse(now)
            if mode == "launch":
                # Coarser steps during a run: each step repaints the whole zone, and the loop
                # must stay fast while the light is being timed.
                level = 255 - (255 - level) // ZONE_RUN_STEP * ZONE_RUN_STEP
            zone_colour = dim(ZONE_COLOUR, level)
        if zone_colour != BLACK:
            n = zone_leds(self.zone_mm)
            if zone_colour != self.zone_key or n != len(self.zone_cache):
                # Worked out again only when the colour changes, not on every frame of a run.
                self.zone_key = zone_colour
                self.zone_cache = zone_gradient(zone_colour, n)
            cache = self.zone_cache
            for k in range(min(n, NUM_LEDS - first)):
                lit[first + k] = cache[k]
        if mode == "count":
            # One flash at the start of each beat, counted back from the end of the countdown.
            left = count_us - t
            # As many LEDs as the zone, at the top where the light will start.
            if left > 0 and (left - 1) % beat_us >= beat_us // 2:
                for i in range(NUM_LEDS - zone_leds(self.zone_mm), NUM_LEDS):
                    lit[i] = WHITE
        if mode == "launch":
            if head is not None:
                lit[head] = WHITE
                if over_zone and head > first:
                    lit[head - 1] = BLACK
                for k in range(len(TAIL)):
                    j = head + k + 1
                    if j < NUM_LEDS:
                        lit[j] = TAIL[k]
        return lit

    def _clock(self, now):
        """Microseconds since the mode began. Long-running modes start again every REBASE_US."""
        t = self.diff(now, self.since)
        if t >= REBASE_US and self.mode != "launch":
            self.since = now
            # The demo carries on from where it was; the other patterns start again.
            self.demo_carry = (self.demo_carry + t) % self._demo_rounds()[1]
            t = 0
        return t

    def _zone_first(self, now):
        """The zone's first LED now: `zone_start`, or on the way there while it slides (slow
        away, fast through the middle, slow to a stop)."""
        if self.move_since is None:
            return self.zone_start
        d = self.diff(now, self.move_since)
        if d < 0 or d >= ZONE_MOVE_US:
            self.move_since = None
            return self.zone_start
        return slide(self.zone_from, self.zone_start, d, ZONE_MOVE_US)

    def _pulse(self, now):
        """The zone's brightness now, 0..255: full, gently down to ZONE_PULSE_MIN and back. It
        runs on its own clock, so it does not jump when the mode changes."""
        if self.pulse_since is None:
            self.pulse_since = now
        p = self.diff(now, self.pulse_since)
        if p < 0 or p >= REBASE_US:
            self.pulse_since = now
            p = 0
        return 255 - tri(p, ZONE_PULSE_US) * (255 - ZONE_PULSE_MIN) // 255

    def _demo_first(self, k):
        """The first LED of the demo's zone in round k (k may be -1, the round before round 0)."""
        return min(DEMO_ZONES[k], NUM_LEDS - zone_leds(self.zone_mm))

    def _demo_rounds(self):
        """Where the demo's light stops in each round, and how long the whole loop lasts."""
        half = zone_leds(self.zone_mm) // 2
        stops = [min(NUM_LEDS - 1, self._demo_first(k) + half + DEMO_SCORES[k] * 1000 // DEMO_STEP_US)
                 for k in range(len(DEMO_SCORES))]
        total = 0
        for stop in stops:
            total += (ZONE_MOVE_US + DEMO_BEATS * DEMO_BEAT_US + (NUM_LEDS - 1 - stop) * DEMO_STEP_US
                      + DEMO_RESULT_US)
        return stops, total

    def _demo(self, t, now):
        """`ATTRACT 1`: countdown, falling light, result, drawn exactly as the game draws them.
        The zone has a new place each round and slides there before the countdown starts."""
        stops, total = self._demo_rounds()
        raw = t + self.demo_carry
        t = raw % total
        count_us = DEMO_BEATS * DEMO_BEAT_US
        for k in range(len(stops)):
            first = self._demo_first(k)
            if t < ZONE_MOVE_US:
                # The very first slide sets off from wherever the zone was last drawn.
                start = self.demo_from if raw < ZONE_MOVE_US else self._demo_first(k - 1)
                return self._game("idle", t, now, slide(start, first, t, ZONE_MOVE_US), -1,
                                  count_us, DEMO_BEAT_US, DEMO_STEP_US)
            t -= ZONE_MOVE_US
            if t < count_us:
                return self._game("count", t, now, first, -1, count_us, DEMO_BEAT_US, DEMO_STEP_US)
            t -= count_us
            fall_us = (NUM_LEDS - 1 - stops[k]) * DEMO_STEP_US
            if t < fall_us:
                return self._game("launch", t, now, first, -1, count_us, DEMO_BEAT_US, DEMO_STEP_US)
            t -= fall_us
            if t < DEMO_RESULT_US:
                lit = self._game("result", t, now, first, DEMO_SCORES[k], count_us, DEMO_BEAT_US,
                                 DEMO_STEP_US)
                # The stopped light stays where the pretend player caught it.
                lit[stops[k]] = WHITE
                return lit
            t -= DEMO_RESULT_US
        return {}

    def _attract(self, t):
        pattern = self.pattern
        if pattern in FULL_PATTERNS:
            lit = {}

            def collect(i, r, g, b):
                lit[i] = (r, g, b)

            paint_full(pattern, t, collect)
            return lit
        if pattern >= 4:
            return attract_frame(pattern, t)
        if pattern == 2:
            # The zone breathes.
            phase = (t // 10000) % 200
            level = phase if phase < 100 else 200 - phase
            colour = (level * ATTRACT_COLOUR[0] // 100, level * ATTRACT_COLOUR[1] // 100,
                      level * ATTRACT_COLOUR[2] // 100)
            return {i: colour for i in range(zone_leds(self.zone_mm))}
        # Pattern 3: a comet bouncing along the strip.
        step = (t // 8000) % (2 * NUM_LEDS)
        head = step if step < NUM_LEDS else 2 * NUM_LEDS - 1 - step
        direction = 1 if step < NUM_LEDS else -1
        lit = {}
        for k in range(12):
            j = head - direction * k
            if 0 <= j < NUM_LEDS:
                f = 12 - k
                lit[j] = (ATTRACT_COLOUR[0] * f // 12, ATTRACT_COLOUR[1] * f // 12,
                          ATTRACT_COLOUR[2] * f // 12)
        return lit

    def tick(self, now, put=None):
        """Updates the renderer for this moment. Returns the pixel writes for the strip.

        `put(i, r, g, b)` writes one LED at once. With it, the patterns that light every LED are
        painted straight to the strip and nothing is returned for them."""
        # The demo is sparse and its light moves every DEMO_STEP_US, so it is not throttled.
        if self.mode == "attract" and self.pattern != 1:
            if self.last_draw is not None and 0 <= self.diff(now, self.last_draw) < ATTRACT_FRAME_US:
                return []
            self.last_draw = now
            if put is not None and self.online(now):
                t = self._clock(now)
                pattern = self.pattern
                if pattern in FULL_PATTERNS:
                    if self.lit:
                        # Blank what the renderer drew, so its record of the strip stays all dark.
                        for i in self.lit:
                            self.r.set(i, BLACK)
                        self.lit = {}
                        self.r.flush()
                    paint_full(pattern, t, put)
                    self.direct = True
                    return []
        if self.direct:
            self.direct = False
            if put is not None:
                for i in range(NUM_LEDS):
                    put(i, 0, 0, 0)
        lit = self.frame(now)
        for i in self.lit:
            if i not in lit:
                self.r.set(i, BLACK)
        for i, colour in lit.items():
            self.r.set(i, colour)
        self.lit = lit
        return self.r.flush()


# ---------------------------------------------------------------------------------------------
# Attract patterns 4 to 9. Integer maths only; `t` is microseconds since the pattern began.


def wheel(h):
    """A colour from the rainbow: h runs 0..767 around it (red, green, blue, back to red)."""
    h %= 768
    if h < 256:
        return (255 - h, h, 0)
    if h < 512:
        return (0, 511 - h, h - 256)
    return (h - 512, 0, 767 - h)


def dim(rgb, level):
    """rgb at level/255."""
    return (rgb[0] * level // 255, rgb[1] * level // 255, rgb[2] * level // 255)


def tri(x, period):
    """A triangle wave: 0 up to 255 and back down over `period`."""
    x %= period
    half = period // 2
    return x * 255 // half if x < half else (period - x) * 255 // half


def _wheel_table():
    table = bytearray(768 * 3)
    for h in range(768):
        r, g, b = dim(wheel(h), FULL_LEVEL)
        table[h * 3] = r
        table[h * 3 + 1] = g
        table[h * 3 + 2] = b
    return table


# The rainbow at FULL_LEVEL as r, g, b bytes, and a soft wave (a squared triangle, 0..255).
WHEEL = _wheel_table()
WAVE = bytes([tri(x, 240) * tri(x, 240) // 255 for x in range(240)])


def paint_full(pattern, t, put):
    """Paints one frame of a full pattern (4, 5, 8 or 9) with `put(i, r, g, b)`, every LED.
    No tuples and no function calls per LED except `put`: this is the board's hot loop."""
    ms = t // 1000
    w = WHEEL
    n = NUM_LEDS
    if pattern == 4:
        # Rainbow river: the whole rainbow flowing down the strip.
        shift = ms // 5
        for i in range(n):
            h = (i * 4 + shift) % 768 * 3
            put(i, w[h], w[h + 1], w[h + 2])
    elif pattern == 5:
        # Two-colour gradient that slides along the strip while both colours drift round the wheel.
        a = (ms // 40) % 768 * 3
        b = (ms // 40 + 300) % 768 * 3
        ar, ag, ab = w[a], w[a + 1], w[a + 2]
        br, bg, bb = w[b], w[b + 1], w[b + 2]
        shift = ms // 12
        for i in range(n):
            x = (i * 2 + shift) % 288
            f = x if x < 144 else 288 - x
            g = 144 - f
            put(i, (ar * g + br * f) // 144, (ag * g + bg * f) // 144, (ab * g + bb * f) // 144)
    elif pattern == 8:
        # A gradient bar that fills the strip from the bottom, then drains away upward.
        phase = (ms // 9) % (2 * n)
        first = 0 if phase < n else phase - n
        last = phase if phase < n else n
        shift = ms // 20
        for i in range(n):
            if first <= i < last:
                h = (i * 2 + shift) % 768 * 3
                put(i, w[h], w[h + 1], w[h + 2])
            elif i == last:
                put(i, 255, 255, 255)
            else:
                put(i, 0, 0, 0)
    else:
        # Pattern 9: waves of one colour rolling up the strip, the colour slowly changing.
        c = (ms // 25) % 768 * 3
        cr, cg, cb = w[c], w[c + 1], w[c + 2]
        wave = WAVE
        shift = ms // 7
        for i in range(n):
            level = wave[(i * 5 - shift) % 240]
            put(i, cr * level // 255, cg * level // 255, cb * level // 255)


def attract_frame(pattern, t):
    """The lit pixels of the sparse patterns (6 and 7) at time t, as {index: (r, g, b)}."""
    ms = t // 1000
    lit = {}
    if pattern == 6:
        # Two comets crossing, each with a long fading tail, changing colour as they go.
        span = 2 * NUM_LEDS
        for c in range(2):
            step = (ms // 6 + c * NUM_LEDS) % span
            head = step if step < NUM_LEDS else span - 1 - step
            direction = 1 if step < NUM_LEDS else -1
            colour = wheel(ms // 15 + c * 384)
            for k in range(28):
                j = head - direction * k
                if 0 <= j < NUM_LEDS:
                    tail = dim(colour, (28 - k) * (28 - k) * 255 // 784)
                    old = lit.get(j)
                    lit[j] = tail if old is None else (min(255, old[0] + tail[0]),
                                                       min(255, old[1] + tail[1]),
                                                       min(255, old[2] + tail[2]))
    else:
        # Pattern 7, sparkle: a dim drifting gradient with bright twinkles fading in and out.
        shift = ms // 30
        for i in range(0, NUM_LEDS, 4):
            lit[i] = dim(wheel(i + shift), 18)
        for k in range(40):
            clock = ms + k * 211
            slot = clock // 900
            j = (k * 73 + slot * 151 + (k + 1) * slot * 29) % NUM_LEDS
            lit[j] = dim(wheel(k * 61 + slot * 97), tri(clock % 900, 900))
    return lit


def result_burst(score_ms, t, centre):
    """The lit pixels of the burst for a hit `score_ms` off, `t` microseconds after the result."""
    for worst, waves, reach in BURSTS:
        if score_ms <= worst:
            break
    else:
        return {}
    colour = result_colour(score_ms)
    rainbow = score_ms <= PERFECT_MS
    lit = {}
    for w in range(waves):
        front = (t - w * BURST_GAP_US) // BURST_US_PER_LED
        for k in range(BURST_TAIL):
            dist = front - k
            if 0 <= dist < reach:
                # Fades along the tail and as the wave nears the end of its reach.
                level = (BURST_TAIL - k) * (reach - dist) * 255 // (BURST_TAIL * reach)
                c = dim(wheel(dist * 5 + w * 256) if rainbow else colour, level)
                if centre + dist < NUM_LEDS:
                    lit[centre + dist] = c
                if centre - dist >= 0:
                    lit[centre - dist] = c
    return lit


class LoopStats:
    """The worst main-loop time since the last report, for `STATS` (bench measurements)."""

    def __init__(self):
        self.worst_us = 0
        self.loops = 0

    def add(self, loop_us):
        self.loops += 1
        if loop_us > self.worst_us:
            self.worst_us = loop_us

    def report(self):
        """The reply line, then the counters start again."""
        line = "STATS worst_us=%d loops=%d" % (self.worst_us, self.loops)
        self.worst_us = 0
        self.loops = 0
        return line


def result_colour(ms):
    if ms < 0 or ms > ORANGE_MS:
        return (255, 0, 0)
    if ms <= PERFECT_MS:
        return (255, 190, 0)
    if ms <= GREEN_MS:
        return (0, 255, 0)
    return (255, 80, 0)
