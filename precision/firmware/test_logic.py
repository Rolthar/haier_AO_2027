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
    LoopStats,
    light_index,
    parse_command,
    us_per_led,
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
        self.assertEqual(parse_command("ZONE 100"), ("ZONE", 100))
        self.assertEqual(parse_command("COUNT 3000 1000"), ("COUNT", 3000, 1000))
        self.assertIsNone(parse_command("ZONE 288"))
        self.assertEqual(parse_command("  hb \r"), ("HB",))
        self.assertEqual(parse_command("STATS"), ("STATS",))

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

    def test_line_reader_takes_bytes_and_drops_long_lines(self):
        reader = LineReader()
        got = [reader.feed(b) for b in b"HB\n"]
        self.assertEqual(got[-1], "HB")
        for b in b"X" * 200:
            self.assertIsNone(reader.feed(b))
        self.assertIsNone(reader.feed(10))
        got = [reader.feed(b) for b in b"IDLE\r\n"]
        self.assertIn("IDLE", got)
        self.assertIsNone([reader.feed(b) for b in b"\xff\xfe\n"][-1])


class PositionTest(unittest.TestCase):
    def test_step_time(self):
        # 3 m/s is 432 LEDs a second: 2314.8 us each.
        self.assertEqual(us_per_led(3000), 2315)
        self.assertEqual(us_per_led(1000), 6944)
        self.assertGreaterEqual(us_per_led(100000), 1)

    def test_starts_at_the_top_and_falls(self):
        step = us_per_led(1000)
        self.assertEqual(light_index(0, step), NUM_LEDS - 1)
        # 1 s at 1 m/s is 144 LEDs.
        self.assertEqual(light_index(1_000_000, step), NUM_LEDS - 1 - 144)

    def test_runs_off_the_bottom(self):
        step = us_per_led(3000)
        run_us = int((NUM_LEDS - 1) * PITCH_MM / 3000 * 1_000_000)
        self.assertEqual(light_index(run_us, step), 0)
        self.assertIsNone(light_index(run_us + 200_000, step))

    def test_matches_the_pi_target(self):
        # judge.ts: the perfect hit is the centre of the drawn zone, (zone_leds - 1) / 2 pitches
        # above LED 0, reached after ((N - 1) * pitch - centre) / speed.
        for zone_mm, speed in [(150, 3000), (100, 5000), (300, 2000)]:
            centre_leds = (zone_leds(zone_mm) - 1) / 2
            distance_mm = (NUM_LEDS - 1 - centre_leds) * PITCH_MM
            target_us = int(distance_mm / speed * 1_000_000)
            exact = NUM_LEDS - 1 - target_us / us_per_led(speed)
            # Whole-microsecond steps put the light within 0.05 LED (about 0.1 ms) of the Pi's maths.
            self.assertAlmostEqual(exact, centre_leds, delta=0.05)
            self.assertLess(light_index(target_us, us_per_led(speed)), zone_leds(zone_mm))

    def test_zone_leds(self):
        self.assertEqual(zone_leds(150), 22)
        self.assertEqual(zone_leds(1), 1)
        self.assertEqual(zone_leds(5000), NUM_LEDS)

    def test_maths_stays_in_small_ints(self):
        small = 2**30
        for speed in (1, 3000, 100000):
            step = us_per_led(speed)
            self.assertLess(speed * logic.LEDS_PER_M, small)
            self.assertLess(10_000_000 + step, small)
        self.assertLess(NUM_LEDS * 765 * logic.MA_PER_CHANNEL * MAX_BRIGHTNESS, small)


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
        self.assertEqual(cap_scale(765 * 30, MAX_BRIGHTNESS), logic.SCALE_ONE)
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
        self.assertEqual(show.r.shown[light_index(100_000, us_per_led(3000))], (255, 255, 255))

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


class TicksTest(unittest.TestCase):
    def test_wrapping_tick_counter(self):
        period = 2**30
        diff = lambda a, b: ((a - b + period // 2) % period) - period // 2  # noqa: E731
        show = Show(Renderer(), diff)
        near_wrap = period - 50_000
        show.command(("LAUNCH", 3000, 150), near_wrap)
        show.command(("HB",), near_wrap)
        later = (near_wrap + 100_000) % period  # wrapped past zero
        show.tick(later)
        self.assertEqual(show.r.shown[light_index(100_000, us_per_led(3000))], (255, 255, 255))

    def test_heartbeat_loss_is_remembered(self):
        show = Show(Renderer())
        show.command(("IDLE",), 0)
        self.assertFalse(show.online(3_000_000))
        # Even if a later difference looked small, the heartbeat stays lost until the next one.
        self.assertFalse(show.online(100))

    def test_stats_report_and_reset(self):
        stats = LoopStats()
        for us in (300, 1200, 800):
            stats.add(us)
        self.assertEqual(stats.report(), "STATS worst_us=1200 loops=3")
        self.assertEqual(stats.report(), "STATS worst_us=0 loops=0")


class CountdownTest(unittest.TestCase):
    def test_top_leds_flash_once_per_beat_and_the_zone_moves(self):
        show = Show(Renderer())
        show.command(("ZONE", 100), 0)
        show.command(("COUNT", 3000, 1000), 0)
        top = NUM_LEDS - 1
        seen = []
        for t in (0, 400000, 600000, 1000000, 1600000, 2100000, 2900000, 3100000):
            show.command(("HB",), t)
            seen.append(top in show.frame(t))
        self.assertEqual(seen, [True, True, False, True, False, True, False, False])
        show.command(("ZONE", 100), 0)
        show.command(("COUNT", 3000, 1000), 0)
        frame = show.frame(0)
        self.assertIn(100, frame)
        self.assertNotIn(0, frame)


class AttractPatternsTest(unittest.TestCase):
    def test_every_pattern_draws_valid_colours_under_the_current_cap(self):
        for pattern in range(1, 10):
            show = Show(Renderer())
            show.command(("ATTRACT", pattern), 0)
            for t in range(0, 14_000_000, 487_000):
                show.command(("HB",), t)
                show.tick(t)
                for r, g, b in show.r.shown:
                    self.assertTrue(0 <= r <= 255 and 0 <= g <= 255 and 0 <= b <= 255, pattern)
                self.assertLessEqual(show.r.shown_current_ma(), logic.CURRENT_LIMIT_MA, pattern)
            self.assertTrue(any(c != BLACK for c in show.r.shown), pattern)

    def test_better_hits_burst_further_and_misses_do_not_burst(self):
        def burst(score_ms):
            show = Show(Renderer())
            show.command(("ZONE", 100), 0)
            show.command(("RESULT", score_ms), 0)
            lit = set()
            for t in range(0, 2_500_000, 20_000):
                show.command(("HB",), t)
                show.tick(t)
                self.assertLessEqual(show.r.shown_current_ma(), logic.CURRENT_LIMIT_MA)
                lit |= {i for i, c in enumerate(show.r.shown) if c != BLACK}
            return len(lit)

        zone = logic.zone_leds(150)
        self.assertEqual(burst(-1), zone)
        self.assertTrue(zone < burst(200) < burst(30) < burst(5))
        self.assertEqual(burst(5), NUM_LEDS)

    def test_playlist_fades_to_dark_where_two_patterns_meet(self):
        cycle = logic.ATTRACT_CYCLE_US
        for step in range(len(logic.PLAYLIST)):
            show = Show(Renderer())
            show.command(("ATTRACT", 1), 0)
            sums = []
            for t in (step * cycle, step * cycle + cycle // 2):
                frame = {}

                def put(i, r, g, b):
                    frame[i] = r + g + b

                show.last_draw = None
                show.command(("HB",), t)
                show.tick(t, put)
                sums.append(sum(frame.values()) + sum(sum(c) for c in show.r.shown))
            self.assertEqual(sums[0], 0, step)
            self.assertGreater(sums[1], 0, step)

    def test_playlist_moves_on_and_survives_the_rebase(self):
        show = Show(Renderer())
        show.command(("ATTRACT", 1), 0)
        seen = set()
        t = 0
        while t < 100_000_000:
            show.command(("HB",), t)
            show.tick(t)
            steps = show.attract_steps + show.diff(t, show.since) // logic.ATTRACT_CYCLE_US
            seen.add(logic.PLAYLIST[steps % len(logic.PLAYLIST)])
            t += 1_000_000
        self.assertEqual(seen, set(logic.PLAYLIST))

    def test_full_patterns_painted_directly_stay_under_the_current_cap(self):
        for pattern in logic.FULL_PATTERNS:
            for t in range(0, 30_000_000, 173_000):
                frame = {}

                def put(i, r, g, b):
                    frame[i] = r + g + b

                logic.paint_full(pattern, t, put)
                self.assertEqual(len(frame), NUM_LEDS, pattern)
                draw = logic.current_ma(sum(frame.values()), logic.MAX_BRIGHTNESS)
                self.assertLessEqual(draw, logic.CURRENT_LIMIT_MA, pattern)

    def test_direct_painting_hands_the_strip_back_dark(self):
        strip = [None] * NUM_LEDS

        def put(i, r, g, b):
            strip[i] = (r, g, b)

        show = Show(Renderer())
        show.command(("ATTRACT", 4), 0)
        self.assertEqual(show.tick(1000, put), [])
        self.assertTrue(any(c != BLACK for c in strip))
        show.command(("IDLE",), 50_000)
        for i, r, g, b in show.tick(60_000, put):
            put(i, r, g, b)
        zone = logic.zone_leds(150)
        self.assertTrue(all(c == BLACK for c in strip[zone:]))
        self.assertEqual(strip[0], logic.ZONE_COLOUR)

    def test_attract_frames_are_throttled(self):
        show = Show(Renderer())
        show.command(("ATTRACT", 4), 0)
        self.assertTrue(show.tick(1000))
        self.assertEqual(show.tick(5000), [])
        self.assertTrue(show.tick(40_000))


if __name__ == "__main__":
    unittest.main()
