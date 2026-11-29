"""Precision LED firmware for the Pimoroni Plasma 2350 (MicroPython) driving 288 APA102 LEDs.

Reads newline-terminated commands from the Pi over USB serial (LAUNCH speed zone, ATTRACT n,
RESULT ms, IDLE, HB), animates the run from its own clock, and writes only the pixels that
change. The current cap, the brightness cap and the 2 s heartbeat blanking live in logic.py and
hold whatever the Pi sends.

For the first BOOT_GRACE_MS after power-up Ctrl-C still works, so mpremote can get in (see
README.md). After that the keyboard interrupt is off, because the USB serial port is the data
port, and a hardware watchdog resets the board if the loop ever stalls.
"""

import sys
import time

import machine
import micropython
import plasma
import select
from plasma import plasma2350

from logic import MAX_BRIGHTNESS, NUM_LEDS, LineReader, Renderer, Show, parse_command

BOOT_GRACE_MS = 3000
WATCHDOG_MS = 2000
STRIP_FPS = 240


def main():
    strip = plasma.APA102(NUM_LEDS, 0, 0, plasma2350.DAT, plasma2350.CLK)
    for i in range(NUM_LEDS):
        strip.set_rgb(i, 0, 0, 0)
    strip.set_brightness(MAX_BRIGHTNESS)
    strip.start(STRIP_FPS)

    # Blank strip during the grace period; Ctrl-C still stops the program here.
    time.sleep_ms(BOOT_GRACE_MS)
    micropython.kbd_intr(-1)
    wdt = machine.WDT(timeout=WATCHDOG_MS)

    renderer = Renderer(NUM_LEDS, MAX_BRIGHTNESS)
    show = Show(renderer)
    reader = LineReader()
    poll = select.poll()
    poll.register(sys.stdin, select.POLLIN)

    # A monotonic microsecond clock that never wraps (ticks_us wraps after about 18 minutes).
    now_us = 0
    last = time.ticks_us()

    while True:
        wdt.feed()
        tick = time.ticks_us()
        now_us += time.ticks_diff(tick, last)
        last = tick

        while poll.poll(0):
            ch = sys.stdin.read(1)
            if not ch:
                break
            line = reader.feed(ch)
            if line is not None:
                cmd = parse_command(line)
                if cmd is not None:
                    show.command(cmd, now_us)

        for i, r, g, b in show.tick(now_us):
            strip.set_rgb(i, r, g, b)


main()
