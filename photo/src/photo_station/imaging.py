"""The framed web copy (the only file uploaded) and the original (kept on the Pi only)."""

from __future__ import annotations

import hashlib
import io
import logging
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageDraw

log = logging.getLogger(__name__)

HAIER_BLUE = (0, 92, 169, 255)


@dataclass(frozen=True)
class EncodedPhoto:
    jpeg: bytes
    width: int
    height: int
    sha256: str

    @property
    def bytes(self) -> int:
        return len(self.jpeg)


def encode_jpeg(image: Image.Image, quality: int) -> bytes:
    """Plain baseline JPEG with no EXIF, so no metadata from the camera leaves the booth."""
    buffer = io.BytesIO()
    image.convert("RGB").save(buffer, "JPEG", quality=quality)
    return buffer.getvalue()


def web_copy(image: Image.Image, long_edge: int) -> Image.Image:
    copy = image.copy()
    copy.thumbnail((long_edge, long_edge), Image.Resampling.LANCZOS, reducing_gap=3.0)
    return copy


class Framer:
    """Composites the frame PNG (with alpha) over the web copy."""

    def __init__(self, frame_path: Path, version: str) -> None:
        self.version = version
        self.frame = Image.open(frame_path).convert("RGBA")
        self._scaled: dict[tuple[int, int], Image.Image] = {}

    def frame_for(self, size: tuple[int, int]) -> Image.Image:
        if size not in self._scaled:
            fw, fh = self.frame.size
            if abs(fw / fh - size[0] / size[1]) > 0.02:
                log.warning("Frame %sx%s does not match the photo shape %sx%s", fw, fh, *size)
            self._scaled[size] = (
                self.frame
                if self.frame.size == size
                else self.frame.resize(size, Image.Resampling.LANCZOS)
            )
        return self._scaled[size]

    def compose(self, photo: Image.Image, long_edge: int, quality: int) -> EncodedPhoto:
        base = web_copy(photo, long_edge).convert("RGBA")
        framed = Image.alpha_composite(base, self.frame_for(base.size))
        jpeg = encode_jpeg(framed, quality)
        return EncodedPhoto(jpeg, framed.width, framed.height, hashlib.sha256(jpeg).hexdigest())


def draw_placeholder_frame(size: tuple[int, int] = (1152, 2048)) -> Image.Image:
    """A plain Haier-blue border with the AO + Haier lockup (assets/lockup.png, white) in the
    bottom band, until the real frame artwork arrives. Transparent in the middle."""
    width, height = size
    frame = Image.new("RGBA", size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(frame)
    border = width // 28
    band = height // 8
    draw.rectangle([0, 0, width, border], HAIER_BLUE)
    draw.rectangle([0, 0, border, height], HAIER_BLUE)
    draw.rectangle([width - border, 0, width, height], HAIER_BLUE)
    draw.rectangle([0, height - band, width, height], HAIER_BLUE)
    lockup = Image.open(Path(__file__).parent / "assets" / "lockup.png").convert("RGBA")
    # The lockup carries its own clear space, so it fills the band's height.
    lockup = lockup.resize(
        (round(band * lockup.width / lockup.height), band), Image.Resampling.LANCZOS
    )
    frame.alpha_composite(lockup, ((width - lockup.width) // 2, height - band))
    return frame


def main() -> None:
    """Regenerates assets/frame-placeholder.png."""
    out = Path(__file__).parent / "assets" / "frame-placeholder.png"
    draw_placeholder_frame().save(out, optimize=True)
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
