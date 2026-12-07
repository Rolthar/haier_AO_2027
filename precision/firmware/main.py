"""Precision LED firmware for the Pimoroni Plasma 2350 (MicroPython) driving 288 APA102 LEDs.

Reads newline-terminated commands from the Pi over USB serial (LAUNCH speed zone, ATTRACT n,
RESULT ms, IDLE, HB, STATS), animates the run from its own clock, and writes only the pixels
that change. The current cap, the brightness cap and the 2 s heartbeat blanking live in logic.py
and hold whatever the Pi sends.

- IDLE comes at the start of every countdown, before a run, so the garbage collector runs then
  and not during the light's run.
- `STATS` replies `STATS worst_us=<n> loops=<n>`: the slowest main-loop pass since the last
  STATS, for checking smoothness on the bench.
- For the first BOOT_GRACE_MS after power-up Ctrl-C still works, so mpremote can get in (see
  README.md). After that the keyboard interrupt is off, because the USB serial port is the data
  port, and a hardware watchdog resets the board if the loop ever stalls.
"""

import gc
import sys
import time

import machine
import micropython
import plasma
import select

from logic import MAX_BRIGHTNESS, NUM_LEDS, LineReader, LoopStats, Renderer, Show, parse_command

BOOT_GRACE_MS = 3000
WATCHDOG_MS = 2000
STRIP_FPS = 240
# The Plasma 2350's data and clock screw terminals. Pimoroni firmware 1.29 no longer ships
# plasma.plasma2350 with these names. If the strip stays dark, swap the two numbers.
PIN_DAT = 15
PIN_CLK = 14


def main():
    strip = plasma.APA102(NUM_LEDS, 0, 0, PIN_DAT, PIN_CLK)
    for i in range(NUM_LEDS):
        strip.set_rgb(i, 0, 0, 0)
    strip.set_brightness(MAX_BRIGHTNESS)
    strip.start(STRIP_FPS)

    # Blank strip during the grace period; Ctrl-C still stops the program here.
    time.sleep_ms(BOOT_GRACE_MS)
    micropython.kbd_intr(-1)
    wdt = machine.WDT(timeout=WATCHDOG_MS)

    show = Show(Renderer(NUM_LEDS, MAX_BRIGHTNESS), time.ticks_diff)
    reader = LineReader()
    stats = LoopStats()
    stdin = sys.stdin.buffer
    poll = select.poll()
    poll.register(sys.stdin, select.POLLIN)
    set_rgb = strip.set_rgb
    gc.collect()

    while True:
        start = time.ticks_us()
        wdt.feed()

        while poll.poll(0):
            data = stdin.read(1)
            if not data:
                break
            line = reader.feed(data[0])
            if line is None:
                continue
            # Restart into the 3 s boot window, so a new program can be copied without unplugging.
            if line.strip() == "RESET":
                machine.reset()
            cmd = parse_command(line)
            if cmd is None:
                continue
            show.command(cmd, time.ticks_us())
            if cmd[0] == "IDLE":
                gc.collect()
            elif cmd[0] == "STATS":
                sys.stdout.write(stats.report() + "\n")

        for i, r, g, b in show.tick(time.ticks_us(), set_rgb):
            set_rgb(i, r, g, b)
        stats.add(time.ticks_diff(time.ticks_us(), start))


main()
