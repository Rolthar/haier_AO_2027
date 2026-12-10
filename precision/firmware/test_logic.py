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
        # Only the old and new light pixels change, not the whole strip.
        self.assertLess(len(show.tick(4_000)), 10)
        show.tick(100_000)
        self.assertEqual(show.r.shown[NUM_LEDS - 1], BLACK)
        self.assertEqual(show.r.shown[light_index(100_000, us_per_led(3000))], (255, 255, 255))

    def test_zone_lightens_while_the_light_passes_over_it(self):
        show = Show(Renderer())
        show.command(("ZONE", 100), 0)
        show.command(("LAUNCH", 3000, 150), 0)
        step = us_per_led(3000)
        n = logic.zone_leds(150)
        before = show.frame(step * 10)
        self.assertLess(before[100][0], logic.ZONE_PASS_COLOUR[0])
        # The light is in the middle of the zone: lighter red, white light, a dark LED below it.
        head = 100 + n // 2
        over = show.frame((NUM_LEDS - 1 - head) * step)
        self.assertEqual(over[head], (255, 255, 255))
        self.assertEqual(over[head - 1], BLACK)
        self.assertEqual(over[100], logic.zone_gradient(logic.ZONE_PASS_COLOUR, n)[0])
        # Past the zone it is the usual red again.
        after = show.frame((NUM_LEDS - 1 - 90) * step)
        self.assertLess(after[100][0], logic.ZONE_PASS_COLOUR[0])

    def test_attract_and_result(self):
        show = Show(Renderer())
        show.command(("ATTRACT", 1), 0)
        self.assertTrue(show.tick(50_000))
        show.command(("RESULT", 4), 100_000)
        show.tick(150_000)
        zone = logic.zone_gradient(logic.result_colour(4), logic.zone_leds(150))
        self.assertEqual(show.r.shown[: len(zone)], zone)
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
        show.command(("ZONE", 100), -logic.ZONE_MOVE_US)
        show.command(("COUNT", 3000, 1000), 0)
        top = NUM_LEDS - 1
        seen = []
        for t in (0, 400000, 600000, 1000000, 1600000, 2100000, 2900000, 3100000):
            show.command(("HB",), t)
            seen.append(top in show.frame(t))
        self.assertEqual(seen, [True, True, False, True, False, True, False, False])
        show.command(("ZONE", 100), -logic.ZONE_MOVE_US)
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
            show.command(("ZONE", 100), -logic.ZONE_MOVE_US)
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
        self.assertEqual(burst(201), zone)
        self.assertTrue(zone < burst(200) < burst(40) < burst(2))
        self.assertEqual(logic.result_colour(40), (0, 255, 0))
        self.assertEqual(logic.result_colour(41), logic.result_colour(200))
        self.assertEqual(logic.result_colour(201), logic.result_colour(-1))
        self.assertEqual(burst(2), NUM_LEDS)
        # Only a hit within PERFECT_MS is gold with rainbow waves; the next ms is green.
        self.assertEqual(logic.result_colour(3), (255, 190, 0))
        self.assertEqual(logic.result_colour(4), (0, 255, 0))
        centre = 150
        late = logic.result_burst(4, 300_000, centre)
        self.assertTrue(all(c[0] == 0 and c[2] == 0 for c in late.values()))
        hues = set()
        for t in (300_000, 700_000, 1_100_000):
            perfect = logic.result_burst(3, t, centre)
            hues |= {c.index(max(c)) for c in perfect.values()}
            # No sparkle away from the waves: only LEDs the first wave has reached are lit.
            front = t // logic.BURST_US_PER_LED
            self.assertTrue(all(abs(i - centre) <= front for i in perfect))
        self.assertEqual(hues, {0, 1, 2})

    def test_demo_plays_a_pretend_game_and_survives_the_rebase(self):
        show = Show(Renderer())
        show.command(("ATTRACT", 1), 0)
        n = logic.zone_leds(150)
        zones = logic.DEMO_ZONES
        self.assertEqual(len(zones), len(logic.DEMO_SCORES))
        # One round of each grade, without the red one (a complete miss).
        colours = {logic.result_colour(ms) for ms in logic.DEMO_SCORES}
        self.assertEqual(len(colours), 3)
        self.assertNotIn(logic.result_colour(999), colours)
        stops, total = show._demo_rounds()
        move = logic.ZONE_MOVE_US
        # The slide comes first; `count` is when the countdown is over.
        count = move + logic.DEMO_BEATS * logic.DEMO_BEAT_US
        fall = (NUM_LEDS - 1 - stops[0]) * logic.DEMO_STEP_US

        def at(t):
            show.command(("HB",), t)
            return show.frame(t)

        def zone_first(frame):
            return min(i for i in frame if frame[i][1] == 0 and frame[i][2] == 0)

        # The zone slides to this round's place with no countdown flash yet.
        frame = at(0)
        self.assertNotIn(NUM_LEDS - 1, frame)
        self.assertEqual(zone_first(frame), 0)
        self.assertTrue(0 < zone_first(at(move // 2)) < zones[0])
        # Then the countdown: the flash at the top, the zone already in place.
        frame = at(move)
        self.assertEqual(frame[NUM_LEDS - 1], logic.WHITE)
        self.assertEqual(zone_first(frame), zones[0])
        # Then the light, part of the way down.
        frame = at(count + fall // 2)
        head = light_index(fall // 2, logic.DEMO_STEP_US)
        self.assertEqual(frame[head], logic.WHITE)
        self.assertTrue(stops[0] < head < NUM_LEDS - 1)
        # Result: the light stays where it was stopped, and the zone takes the grade's colour
        # once its flash is over.
        frame = at(count + fall + logic.RESULT_FLASH_US + 1000)
        self.assertEqual(frame[stops[0]], logic.WHITE)
        grade = logic.result_colour(logic.DEMO_SCORES[0])
        self.assertEqual(frame[zones[0]], logic.zone_gradient(grade, n)[0])
        # The next round slides the zone on to a new place.
        second = count + fall + logic.DEMO_RESULT_US
        self.assertEqual(zone_first(at(second)), zones[0])
        self.assertEqual(zone_first(at(second + move)), zones[1])
        # The loop carries on across the rebase instead of starting again.
        t = second + move
        while t < logic.REBASE_US + 5_000_000 or t % total < move:
            t += 500_000
            show.command(("HB",), t)
            show.tick(t)
        fresh = Show(Renderer())
        fresh.command(("ATTRACT", 1), 0)
        fresh.pulse_since = show.pulse_since
        fresh.command(("HB",), t % total)
        self.assertEqual(show.frame(t), fresh.frame(t % total))
        # A real game then slides the zone from where the demo left it.
        shown = show.zone_shown
        show.command(("ZONE", 250), t)
        show.command(("IDLE",), t)
        self.assertEqual(min(show.frame(t)), shown)
        self.assertEqual(min(at(t + move)), 250)

    def test_zone_fades_evenly_from_its_centre_to_both_ends(self):
        for n in (1, 2, 21, 22):
            zone = logic.zone_gradient((200, 100, 0), n)
            self.assertEqual(zone, zone[::-1], n)
            self.assertEqual(max(zone), zone[n // 2], n)
        zone = logic.zone_gradient((255, 0, 0), 21)
        self.assertEqual(zone[10][0], 255)
        self.assertEqual(zone[0][0], logic.ZONE_EDGE)
        self.assertEqual(sorted(zone[:11]), zone[:11])
        # A zone that runs off the top of the strip is cut, not wrapped.
        show = Show(Renderer())
        show.command(("ZONE", NUM_LEDS - 5), -logic.ZONE_MOVE_US)
        show.command(("IDLE",), 0)
        self.assertEqual(sorted(show.frame(0)), list(range(NUM_LEDS - 5, NUM_LEDS)))

    def test_zone_slides_to_its_new_place(self):
        show = Show(Renderer())
        show.command(("IDLE",), 0)
        n = logic.zone_leds(150)
        show.command(("ZONE", 200), 0)
        # ZONE, IDLE and COUNT arrive together: the slide carries on through them.
        show.command(("IDLE",), 0)
        show.command(("COUNT", 3000, 1000), 0)
        firsts = []
        for t in range(0, logic.ZONE_MOVE_US + 1, 20_000):
            zone = [i for i in show.frame(t) if i < NUM_LEDS - n]
            self.assertEqual(zone, list(range(zone[0], zone[0] + n)))
            firsts.append(zone[0])
        self.assertEqual((firsts[0], firsts[-1]), (0, 200))
        self.assertEqual(firsts, sorted(firsts))
        self.assertTrue(0 < firsts[len(firsts) // 2] < 200)
        # Slow away and slow to a stop: the ends move less per frame than the middle.
        steps = [b - a for a, b in zip(firsts, firsts[1:])]
        self.assertLess(steps[0], max(steps))
        self.assertLess(steps[-1], max(steps))
        # It slides down as well, and a run starts with the zone already in its place.
        show.command(("ZONE", 50), 1_000_000)
        self.assertTrue(50 < min(show.frame(1_300_000)) < 200)
        show.command(("LAUNCH", 3000, 150), 1_300_000)
        self.assertEqual(min(show.frame(1_300_000)), 50)

    def test_zone_swells_gently_and_never_goes_dark(self):
        show = Show(Renderer())
        show.command(("IDLE",), 0)
        n = logic.zone_leds(150)
        mid = n // 2
        levels = []
        for t in range(0, 2 * logic.ZONE_PULSE_US, 5_000):
            show.command(("HB",), t)
            levels.append(show.frame(t)[mid][0])

        def at(level):
            return logic.zone_gradient(logic.dim(logic.ZONE_COLOUR, level), n)[mid][0]

        self.assertEqual(max(levels), at(255))
        self.assertEqual(min(levels), at(logic.ZONE_PULSE_MIN))
        # No step is big enough to look like a blink.
        self.assertLessEqual(max(abs(a - b) for a, b in zip(levels, levels[1:])), 3)
        # The swell keeps its place when the mode changes.
        t = logic.ZONE_PULSE_US // 2
        show.command(("COUNT", 3000, 1000), t)
        self.assertEqual(show.frame(t)[mid][0], at(logic.ZONE_PULSE_MIN))
        # It carries on during a run, in coarser steps so the timed loop stays fast: most
        # frames only move the light.
        show.command(("LAUNCH", 3000, 150), t)
        seen = set()
        repaints = 0
        for dt in range(0, logic.ZONE_PULSE_US, 2_000):
            repaints += len(show.tick(t + dt)) > 10
            seen.add(show.r.shown[mid][0])
        self.assertEqual((min(seen), max(seen)), (at(63), at(255)))
        self.assertLessEqual(repaints, 2 * (255 - logic.ZONE_PULSE_MIN) // logic.ZONE_RUN_STEP + 2)
        self.assertEqual(logic.REBASE_US % logic.ZONE_PULSE_US, 0)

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
        self.assertEqual(strip[:zone], logic.zone_gradient(logic.ZONE_COLOUR, zone))

    def test_attract_frames_are_throttled(self):
        show = Show(Renderer())
        show.command(("ATTRACT", 4), 0)
        self.assertTrue(show.tick(1000))
        self.assertEqual(show.tick(5000), [])
        self.assertTrue(show.tick(40_000))


if __name__ == "__main__":
    unittest.main()
