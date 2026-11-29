"""Desktop tests for the firmware's pure logic. Run from this folder:

    python3 -m unittest -v test_logic
"""

import unittest

import logic
from logic import (
    BLACK,
    CURRENT_LIMIT_MA,
    MAX_BRIGHTNESS,
    NUM_LEDS,
    LineReader,
    Renderer,
    Show,
    cap_scale,
    current_ma,
    light_index,
    light_milli_leds,
    parse_command,
    zone_leds,
)

PITCH_MM = 1000 / logic.LEDS_PER_M


class ParseCommandTest(unittest.TestCase):
    def test_valid_commands(self):
        self.assertEqual(parse_command("LAUNCH 3000 150\n"), ("LAUNCH", 3000, 150))
        self.assertEqual(parse_command("ATTRACT 1"), ("ATTRACT", 1))
        self.assertEqual(parse_command("RESULT 5"), ("RESULT", 5))
        self.assertEqual(parse_command("RESULT -1"), ("RESULT", -1))
        self.assertEqual(parse_command("IDLE"), ("IDLE",))
        self.assertEqual(parse_command("  hb \r"), ("HB",))

    def test_invalid_commands(self):
        for line in [
            "",
            "LAUNCH",
            "LAUNCH 3000",
            "LAUNCH 3000 150 9",
            "LAUNCH 0 150",
            "LAUNCH 3000 0",
            "LAUNCH 3.5 150",
            "ATTRACT 10",
            "RESULT -2",
            "IDLE 1",
            "BRIGHT 31",
            "\x03",
        ]:
            self.assertIsNone(parse_command(line), line)

    def test_line_reader_drops_long_lines(self):
        reader = LineReader()
        got = [reader.feed(c) for c in "HB\n"]
        self.assertEqual(got[-1], "HB")
        for c in "X" * 200:
            self.assertIsNone(reader.feed(c))
        self.assertIsNone(reader.feed("\n"))
        got = [reader.feed(c) for c in "IDLE\r\n"]
        self.assertIn("IDLE", got)


class PositionTest(unittest.TestCase):
    def test_starts_at_the_top_and_falls(self):
        self.assertEqual(light_index(0, 3000), NUM_LEDS - 1)
        # 1 s at 1 m/s is 144 LEDs.
        self.assertEqual(light_index(1_000_000, 1000), NUM_LEDS - 1 - 144)

    def test_runs_off_the_bottom(self):
        run_us = int((NUM_LEDS - 1) * PITCH_MM / 3000 * 1_000_000)
        self.assertEqual(light_index(run_us, 3000), 0)
        self.assertIsNone(light_index(run_us + 200_000, 3000))

    def test_matches_the_pi_target(self):
        # The Pi's target (judge.ts) is the zone centre: (N - 1) * pitch - zone / 2 from the top.
        zone_mm, speed = 150, 3000
        distance_mm = (NUM_LEDS - 1) * PITCH_MM - zone_mm / 2
        target_us = int(distance_mm / speed * 1_000_000)
        pos_mm = light_milli_leds(target_us, speed) / 1000 * PITCH_MM
        self.assertAlmostEqual(pos_mm, zone_mm / 2, delta=0.1)
        self.assertLess(light_index(target_us, speed), zone_leds(zone_mm))

    def test_zone_leds(self):
        self.assertEqual(zone_leds(150), 22)
        self.assertEqual(zone_leds(1), 1)
        self.assertEqual(zone_leds(5000), NUM_LEDS)


class CurrentCapTest(unittest.TestCase):
    def test_full_white_is_capped(self):
        r = Renderer()
        for i in range(NUM_LEDS):
            r.set(i, (255, 255, 255))
        r.flush()
        self.assertLessEqual(r.shown_current_ma(), CURRENT_LIMIT_MA + 1)
        # Uncapped, this frame would draw far more.
        self.assertGreater(current_ma(NUM_LEDS * 765, MAX_BRIGHTNESS), 3 * CURRENT_LIMIT_MA)

    def test_small_frames_are_not_scaled(self):
        self.assertEqual(cap_scale(765 * 30, MAX_BRIGHTNESS), 1.0)
        r = Renderer()
        r.set(5, (255, 255, 255))
        self.assertEqual(r.flush(), [(5, 255, 255, 255)])

    def test_brightness_cannot_exceed_the_maximum(self):
        self.assertEqual(Renderer(brightness=31).brightness, MAX_BRIGHTNESS)

    def test_only_changed_pixels_are_written(self):
        r = Renderer()
        r.set(1, (10, 0, 0))
        r.set(2, (0, 10, 0))
        self.assertEqual(len(r.flush()), 2)
        self.assertEqual(r.flush(), [])
        r.set(2, (0, 10, 0))
        r.set(3, (0, 0, 10))
        self.assertEqual(r.flush(), [(3, 0, 0, 10)])

    def test_rescales_everything_when_the_cap_kicks_in(self):
        r = Renderer()
        r.set(0, (255, 0, 0))
        r.flush()
        for i in range(1, NUM_LEDS):
            r.set(i, (255, 255, 255))
        writes = r.flush()
        self.assertIn(0, [w[0] for w in writes])
        self.assertLess(r.shown[0][0], 255)


class ShowTest(unittest.TestCase):
    def test_blanks_without_heartbeat(self):
        show = Show(Renderer())
        show.command(("IDLE",), 0)
        self.assertTrue(show.tick(1_000_000))
        self.assertTrue(any(c != BLACK for c in show.r.shown))
        show.tick(2_100_000)
        self.assertTrue(all(c == BLACK for c in show.r.shown))
        show.command(("HB",), 2_200_000)
        show.tick(2_300_000)
        self.assertTrue(any(c != BLACK for c in show.r.shown))

    def test_launch_moves_the_light_down(self):
        show = Show(Renderer())
        show.command(("LAUNCH", 3000, 150), 0)
        show.tick(0)
        self.assertEqual(show.r.shown[NUM_LEDS - 1], (255, 255, 255))
        writes = show.tick(100_000)
        # Only the old and new light pixels change, not the whole strip.
        self.assertLess(len(writes), 10)
        self.assertEqual(show.r.shown[NUM_LEDS - 1], BLACK)
        self.assertEqual(show.r.shown[light_index(100_000, 3000)], (255, 255, 255))

    def test_attract_and_result(self):
        show = Show(Renderer())
        show.command(("ATTRACT", 1), 0)
        self.assertTrue(show.tick(50_000))
        show.command(("RESULT", 4), 100_000)
        show.tick(150_000)
        self.assertEqual(show.r.shown[0], logic.result_colour(4))
        show.command(("ATTRACT", 0), 200_000)
        show.tick(250_000)
        self.assertTrue(all(c == BLACK for c in show.r.shown))


if __name__ == "__main__":
    unittest.main()
