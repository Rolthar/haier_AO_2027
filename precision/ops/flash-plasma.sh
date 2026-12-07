#!/usr/bin/env bash
# Copies the LED program (logic.py, main.py) to the Plasma 2350 from the Pi, without unplugging it.
# Run on the Pi with sudo, from a folder holding the two files:  sudo bash flash-plasma.sh [folder]
# Needs: sudo apt install -y micropython-mpremote
set -euo pipefail
dir="${1:-.}"
systemctl stop precision-game            # it holds /dev/plasma open
trap 'systemctl start precision-game' EXIT
# Ask the running program to restart. Ctrl-C only works in the first 3 s after a restart.
# A board with an older program ignores this: unplug and replug its USB cable instead.
printf 'RESET\n' >/dev/plasma || true
sleep 1.5
until [[ -e /dev/plasma ]]; do sleep 0.1; done
mpremote connect /dev/plasma cp "${dir}/logic.py" :logic.py + cp "${dir}/main.py" :main.py + reset
sleep 4
