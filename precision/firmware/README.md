# Precision LED firmware (Plasma 2350, MicroPython)

`main.py` runs on a Pimoroni Plasma 2350 and drives the 2 m strip of 288 APA102 LEDs. The Precision game process on the Pi sends newline-terminated text commands over USB serial (`/dev/plasma` on the Pi):

| Command | Effect |
|---|---|
| `LAUNCH <speed mm/s> <zone mm>` | Start a run: the light starts at the top LED and moves down on the board's own clock. The zone is drawn at the bottom as `zone_leds(zone_mm)` LEDs, and the Pi's perfect hit is the centre of exactly those LEDs. While the light is over the zone, the zone turns a lighter red (`ZONE_PASS_COLOUR`) and the LED just below the light goes dark, so the white light stands out |
| `ATTRACT <n>` | Attract pattern: 0 off, 1 the demo (a pretend game on a loop, sped up: a quick countdown, the light falling, a result burst, with the zone sliding to a new place each round; tune it with the `DEMO_` values in `logic.py`), 2 a breathing zone, 3 a bouncing comet, 4 a rainbow river, 5 a sliding two-colour gradient, 6 two crossing comets, 7 sparkle, 8 a gradient bar that fills and drains, 9 rolling waves of one colour |
| `RESULT <ms>` | Flash the zone: gold up to 3 ms (`PERFECT_MS`), green up to 40 ms (`GREEN_MS`), orange up to 200 ms (`ORANGE_MS`), red above that and for `-1` (too early or missed). Gold, green and orange also send waves out from the zone both ways (`BURSTS` in `logic.py`): gold, four rainbow waves to both ends of the strip; green, three waves of 160 LEDs; orange, two waves of 80 LEDs. Red has no waves. The waves move one LED every 5 ms (`BURST_US_PER_LED`), so the longest burst (gold) ends about 2.4 s after the result, inside the 2.5 s a try's result shows |
| `ZONE <first LED>` | Moves the zone: it is drawn upward from this LED (0 is the bottom LED, and the default). The zone slides to its new place over 1 s (`ZONE_MOVE_US`); a `LAUNCH` puts it there at once. The Pi sends it before each `IDLE` |
| `COUNT <ms left> <beat ms>` | The countdown: the zone, plus as many LEDs as the zone at the top flashing once per beat until the time is up (3 flashes for `COUNT 3000 1000`). Sent after `IDLE` |
| `IDLE` | The zone only, brightest at its centre (the perfect hit) and fading to both ends (`ZONE_EDGE`), its brightness swelling gently (`ZONE_PULSE_MIN` and `ZONE_PULSE_US` in `logic.py`; during a run it moves in coarser steps, `ZONE_RUN_STEP`, so the loop stays fast). Sent at the start of every countdown, so the firmware runs the garbage collector then, never during a run |
| `HB` | Heartbeat, 4 times a second |
| `RESET` | Restarts the board. Ctrl-C works for the next 3 s, so `mpremote` can copy a new program without unplugging USB (`precision/ops/flash-plasma.sh` does this on the Pi) |
| `STATS` | Replies `STATS worst_us=<n> loops=<n>`: the slowest main-loop pass and the loop count since the last `STATS`. For measuring smoothness on the bench |

The firmware enforces these whatever the Pi sends:

- a current cap of 2.5 A (`CURRENT_LIMIT_MA`), by scaling the whole frame down;
- a maximum APA102 global brightness of 16 of 31 (`MAX_BRIGHTNESS`);
- a blank strip when no command or `HB` has arrived for 2 s.

Only the pixels that change are written each frame. Every per-frame number is a small integer (under 2^30), so MicroPython allocates nothing while the light runs: times are `time.ticks_diff` differences from the moment the mode began, and the light moves one LED every `us_per_led(speed)` microseconds (whole microseconds keep it within about 0.1 ms of the Pi's maths). Serial input is read as bytes with `sys.stdin.buffer.read(1)`. The keyboard interrupt is turned off after a 3 s boot grace period, and a 2 s hardware watchdog resets the board if the loop stalls.

**Power:** put the strip's 5 V supply on the same switched power board as the Pi. APA102 LEDs hold their last frame when data stops, so a strip that stays powered while the Pi and Plasma are off can stay lit.

`logic.py` holds everything that does not touch hardware (parsing, motion, current cap, animations), so it is tested on a desktop. The geometry must match `precision/src/judge.ts`.

## Test the logic on a desktop

```sh
cd precision/firmware
python3 -m unittest -v test_logic
```

## Flash a board

1. Install Pimoroni's MicroPython for the Plasma 2350. Hold **BOOT**, plug the board into USB, and copy the latest `pimoroni_plasma2350` `.uf2` from [pimoroni/pimoroni-pico-rp2350 releases](https://github.com/pimoroni/pimoroni-pico-rp2350/releases) (the pimoroni/plasma releases only hold the wireless "W" board) onto the `RP2350` drive that appears. Use the same release on the spare.
2. Install mpremote: `pipx install mpremote` (or `uv tool install mpremote`).
3. Copy the firmware and reset:

   ```sh
   cd precision/firmware
   mpremote cp logic.py :logic.py + cp main.py :main.py + reset
   ```

To update a running board, unplug and replug USB and run the same `mpremote` command within 3 s: Ctrl-C only works during the boot grace period. If you miss it, hold BOOT while plugging in and flash the `.uf2` again; that keeps the files.

## Wiring test (day one, before the Pi)

With the strip wired as in [HARDWARE.md](../../docs/HARDWARE.md) (ground, data and clock to the Plasma, the strip's own power wires to the 5 V 6 A supply), run a quick test from the REPL before copying `main.py`:

```sh
mpremote
```

```python
import plasma
s = plasma.APA102(288, 0, 0, 15, 14)
s.start()
s.set_brightness(8)
for i in range(288): s.set_rgb(i, 0, 0, 0)
s.set_rgb(0, 255, 0, 0)      # bottom LED red: the input end is the bottom
s.set_rgb(287, 0, 0, 255)    # top LED blue
```

Check:

- LED 0, at the strip's input plug, is red and LED 287 at the top is blue. If the colours are wrong, the strip's colour order differs (APA102 is usually BGR): swap the channels in `main.py`'s `set_rgb` call.
- If nothing lights, swap data and clock at the Plasma's screw terminals.
- With the full firmware, `ATTRACT 1` should show the demo game (a red zone, white flashes at the top, then a white light falling). `printf 'STATS\n' > /dev/ttyACM0; timeout 1 cat /dev/ttyACM0` prints the worst loop time; at 3 m/s an LED passes every 2.3 ms, so the worst loop should stay well under that while a run is going. Send it from a terminal with `mpremote` closed: `printf 'ATTRACT 1\nHB\n' > /dev/ttyACM0`. The strip blanks 2 s later, because nothing sends `HB`.
- Measure the supply current with all LEDs white (`for i in range(288): s.set_rgb(i, 255, 255, 255)` at brightness 16). Through `main.py` the cap must hold it at or under 2.5 A.

Things to confirm on the bench, from Pimoroni's API: that `set_brightness` is global for APA102 and is kept by later `set_rgb` calls, and that `start(240)` refreshes the strip smoothly. If the run looks steppy on a 240 fps phone video, the plan's fallback is a C rewrite with the same commands.
