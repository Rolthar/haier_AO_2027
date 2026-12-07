"""The photo light ("flash"): a 12V LED work light beside the camera, switched from one GPIO pin
through a MOSFET module. High is on. It is lit for about a second around each photo, never
pulsed or dimmed: a pulsed light bands with the camera's rolling shutter.

The docent's Flash toggle is kept in a file, so it survives a restart and every iPad shows the
same state.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)


class PhotoLight:
    def __init__(self, pin: int, off_marker: Path, max_on_s: float, device: Any = None) -> None:
        """`device` needs on(), off() and close(); tests pass a fake. Without one, the pin is
        opened with gpiozero, which starts it low."""
        self._off_marker = off_marker
        self._max_on_s = max_on_s
        self._lock = threading.Lock()
        self._timer: threading.Timer | None = None
        self.lit = False
        #: Why the pin could not be opened, or None. The light's own presence can't be detected.
        self.error: str | None = None
        self._device = device
        if device is None:
            try:
                from gpiozero import DigitalOutputDevice  # type: ignore[import-not-found]

                self._device = DigitalOutputDevice(pin, active_high=True, initial_value=False)
            except Exception as exc:  # no GPIO must never stop the booth
                self.error = f"GPIO {pin} unavailable: {exc}"
                log.warning("Photo light: %s. Photos are taken without it", self.error)

    @property
    def enabled(self) -> bool:
        return not self._off_marker.exists()

    def set_enabled(self, enabled: bool) -> None:
        if enabled:
            self._off_marker.unlink(missing_ok=True)
        else:
            self._off_marker.touch()
            self.off()

    def on(self) -> bool:
        """Lights up if the toggle is on and the pin works. Returns whether it is lit. It goes
        off by itself after `max_on_s`, so a hung capture can't leave it on."""
        with self._lock:
            if self._device is None or not self.enabled:
                return False
            if not self.lit:
                self._device.on()
                self.lit = True
                self._timer = threading.Timer(self._max_on_s, self.off)
                self._timer.daemon = True
                self._timer.start()
            return True

    def off(self) -> None:
        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            if self._device is not None:
                self._device.off()
            self.lit = False

    def close(self) -> None:
        self.off()
        with self._lock:
            if self._device is not None:
                self._device.close()
                self._device = None

    def info(self) -> dict[str, Any]:
        return {"enabled": self.enabled, "lit": self.lit, "error": self.error}
