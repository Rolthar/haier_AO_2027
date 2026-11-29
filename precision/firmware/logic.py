"""Pure logic for the Precision LED firmware: command parsing, motion, the current cap and the
animations. No hardware imports, so it runs (and is tested) on desktop Python as well as on the
Plasma 2350's MicroPython.

Geometry matches precision/src/judge.ts: 288 LEDs at 144 per metre, LED 0 at the bottom (the
strip's input end). A run starts at the top LED and moves down at the commanded speed. The target
zone is the bottom `zone_mm` of the strip.

Times are integer microseconds, so long uptimes keep full precision on MicroPython's
single-precision floats.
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

HB_TIMEOUT_US = 2000000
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
    elif name in ("IDLE", "HB") and not values:
        return (name,)
    return None


class LineReader:
    """Collects bytes into lines. Over-long lines are dropped, so noise cannot grow memory."""

    def __init__(self):
        self.buf = ""
        self.overflow = False

    def feed(self, ch):
        """Feeds one character. Returns a complete line, or None."""
        if ch in ("\n", "\r"):
            line, overflow = self.buf, self.overflow
            self.buf, self.overflow = "", False
            return None if overflow or not line else line
        if len(self.buf) >= MAX_LINE:
            self.overflow = True
        else:
            self.buf += ch
        return None


# ---------------------------------------------------------------------------------------------
# Motion


def light_milli_leds(elapsed_us, speed_mm_s):
    """Position of the light in thousandths of an LED, from LED 0 at the bottom. Starts at the top
    LED and falls at speed_mm_s."""
    travelled = speed_mm_s * elapsed_us * LEDS_PER_M // 1000000
    return (NUM_LEDS - 1) * 1000 - travelled


def light_index(elapsed_us, speed_mm_s):
    """The LED the light is on, or None once it has run off the bottom."""
    pos = light_milli_leds(elapsed_us, speed_mm_s)
    index = (pos + 500) // 1000
    return index if index >= 0 else None


def zone_leds(zone_mm):
    """How many LEDs from the bottom make up the zone (LED i sits at i * pitch)."""
    count = -(-zone_mm * LEDS_PER_M // 1000)  # ceil
    return max(1, min(NUM_LEDS, count))


# ---------------------------------------------------------------------------------------------
# Current cap


def current_ma(channel_sum, brightness):
    """Estimated strip current for a frame whose r + g + b values add up to channel_sum."""
    return NUM_LEDS * IDLE_MA_PER_LED + channel_sum * MA_PER_CHANNEL * brightness / (255 * 31)


def cap_scale(channel_sum, brightness):
    """The factor (0..1) all colours are multiplied by to keep the frame under the current cap."""
    if channel_sum <= 0:
        return 1.0
    allowed = CURRENT_LIMIT_MA - NUM_LEDS * IDLE_MA_PER_LED
    draw = channel_sum * MA_PER_CHANNEL * brightness / (255 * 31)
    return 1.0 if draw <= allowed else allowed / draw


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
        self.scale = 1.0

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
            out = (int(r * scale), int(g * scale), int(b * scale))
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


class Show:
    """Turns commands and time into pixels. `tick` draws only the pixels whose colour changes."""

    def __init__(self, renderer):
        self.r = renderer
        self.mode = "blank"
        self.since_us = 0
        self.last_hb_us = None
        self.zone_mm = 150
        self.speed_mm_s = 3000
        self.pattern = 0
        self.result_ms = -1
        self.lit = {}

    def command(self, cmd, now_us):
        """Applies a parsed command. Every valid command also counts as a heartbeat."""
        self.last_hb_us = now_us
        name = cmd[0]
        if name == "HB":
            return
        self.since_us = now_us
        if name == "LAUNCH":
            self.mode = "launch"
            self.speed_mm_s = cmd[1]
            self.zone_mm = cmd[2]
        elif name == "ATTRACT":
            self.pattern = cmd[1]
            self.mode = "attract" if cmd[1] else "blank"
        elif name == "RESULT":
            self.mode = "result"
            self.result_ms = cmd[1]
        elif name == "IDLE":
            self.mode = "idle"

    def online(self, now_us):
        return self.last_hb_us is not None and now_us - self.last_hb_us <= HB_TIMEOUT_US

    def frame(self, now_us):
        """The lit pixels for this moment, as {index: (r, g, b)}."""
        if not self.online(now_us):
            return {}
        t = now_us - self.since_us
        mode = self.mode
        if mode == "blank":
            return {}
        if mode == "attract":
            return self._attract(t)
        lit = {}
        zone = zone_leds(self.zone_mm)
        zone_colour = ZONE_COLOUR
        if mode == "result":
            zone_colour = result_colour(self.result_ms)
            if t < RESULT_FLASH_US and (t // RESULT_BLINK_US) % 2 == 1:
                zone_colour = BLACK
        for i in range(zone):
            if zone_colour != BLACK:
                lit[i] = zone_colour
        if mode == "launch":
            head = light_index(t, self.speed_mm_s)
            if head is not None:
                lit[head] = WHITE
                for k, colour in enumerate(TAIL):
                    j = head + k + 1
                    if j < NUM_LEDS:
                        lit[j] = colour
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

    def tick(self, now_us):
        """Updates the renderer for this moment. Returns the pixel writes for the strip."""
        lit = self.frame(now_us)
        for i in self.lit:
            if i not in lit:
                self.r.set(i, BLACK)
        for i, colour in lit.items():
            self.r.set(i, colour)
        self.lit = lit
        return self.r.flush()


def result_colour(ms):
    if ms < 0:
        return (255, 0, 0)
    if ms <= 10:
        return (255, 190, 0)
    if ms <= 50:
        return (0, 255, 0)
    return (255, 80, 0)
