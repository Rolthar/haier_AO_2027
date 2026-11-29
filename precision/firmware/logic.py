"""Pure logic for the Precision LED firmware: command parsing, motion, the current cap and the
animations. No hardware imports, so it runs (and is tested) on desktop Python as well as on the
Plasma 2350's MicroPython.

Geometry matches precision/src/judge.ts: 288 LEDs at 144 per metre, LED 0 at the bottom (the
strip's input end). A run starts at the top LED and moves down at the commanded speed. The target
zone is drawn as `zone_leds(zone_mm)` LEDs from the bottom; the Pi's perfect hit is the centre of
exactly those LEDs.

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
ZONE_COLOUR = (60, 0, 0)
ATTRACT_COLOUR = (20, 80, 255)
TAIL = ((120, 120, 120), (50, 50, 50), (15, 15, 15))
RESULT_FLASH_US = 1200000
RESULT_BLINK_US = 200000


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
        self.step_us = us_per_led(3000)
        self.pattern = 0
        self.result_ms = -1
        self.lit = {}

    def command(self, cmd, now):
        """Applies a parsed command. Every valid command also counts as a heartbeat."""
        self.last_hb = now
        name = cmd[0]
        if name in ("HB", "STATS"):
            return
        self.since = now
        if name == "LAUNCH":
            self.mode = "launch"
            self.step_us = us_per_led(cmd[1])
            self.zone_mm = cmd[2]
        elif name == "ATTRACT":
            self.pattern = cmd[1]
            self.mode = "attract" if cmd[1] else "blank"
        elif name == "RESULT":
            self.mode = "result"
            self.result_ms = cmd[1]
        elif name == "IDLE":
            self.mode = "idle"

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
        t = self.diff(now, self.since)
        if t >= REBASE_US and mode != "launch":
            self.since = now
            t = 0
        if mode == "attract":
            return self._attract(t)
        lit = {}
        zone_colour = ZONE_COLOUR
        if mode == "result":
            zone_colour = result_colour(self.result_ms)
            if t < RESULT_FLASH_US and (t // RESULT_BLINK_US) % 2 == 1:
                zone_colour = BLACK
        if zone_colour != BLACK:
            for i in range(zone_leds(self.zone_mm)):
                lit[i] = zone_colour
        if mode == "launch":
            head = light_index(t, self.step_us)
            if head is not None:
                lit[head] = WHITE
                for k in range(len(TAIL)):
                    j = head + k + 1
                    if j < NUM_LEDS:
                        lit[j] = TAIL[k]
        return lit

    def _attract(self, t):
        if self.pattern == 2:
            # The zone breathes.
            phase = (t // 10000) % 200
            level = phase if phase < 100 else 200 - phase
            colour = (level * ATTRACT_COLOUR[0] // 100, level * ATTRACT_COLOUR[1] // 100,
                      level * ATTRACT_COLOUR[2] // 100)
            return {i: colour for i in range(zone_leds(self.zone_mm))}
        # Pattern 1 (and any other): a comet bouncing along the strip.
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

    def tick(self, now):
        """Updates the renderer for this moment. Returns the pixel writes for the strip."""
        lit = self.frame(now)
        for i in self.lit:
            if i not in lit:
                self.r.set(i, BLACK)
        for i, colour in lit.items():
            self.r.set(i, colour)
        self.lit = lit
        return self.r.flush()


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
    if ms < 0:
        return (255, 0, 0)
    if ms <= 10:
        return (255, 190, 0)
    if ms <= 50:
        return (0, 255, 0)
    return (255, 80, 0)
