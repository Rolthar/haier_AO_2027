from __future__ import annotations

import hashlib
import io

from PIL import Image

from photo_station.camera import FakeCamera, rotate
from photo_station.config import DEFAULT_FRAME
from photo_station.imaging import Framer, draw_placeholder_frame


def framer() -> Framer:
    return Framer(DEFAULT_FRAME, "placeholder-1")


def test_portrait_full_resolution_becomes_2048_long_edge() -> None:
    # A 12 MP Camera Module 3 frame, rotated for the portrait mount.
    still = rotate(Image.new("RGB", (4608, 2592), (120, 90, 60)), 90)
    assert still.size == (2592, 4608)
    out = framer().compose(still, 2048, 85)
    assert (out.width, out.height) == (1152, 2048)
    decoded = Image.open(io.BytesIO(out.jpeg))
    assert decoded.format == "JPEG"
    assert decoded.size == (1152, 2048)
    assert decoded.mode == "RGB"
    assert out.sha256 == hashlib.sha256(out.jpeg).hexdigest()
    assert out.bytes == len(out.jpeg)
    assert "exif" not in decoded.info


def test_landscape_keeps_its_shape() -> None:
    out = framer().compose(Image.new("RGB", (4608, 2592)), 2048, 85)
    assert (out.width, out.height) == (2048, 1152)


def test_frame_is_drawn_over_the_photo() -> None:
    still = Image.new("RGB", (2592, 4608), (255, 255, 255))
    decoded = Image.open(io.BytesIO(framer().compose(still, 2048, 85).jpeg)).convert("RGB")
    r, _g, b = decoded.getpixel((5, 1000))  # the blue border
    assert b > 140 and r < 40
    assert decoded.getpixel((576, 1000)) == (255, 255, 255)  # the middle shows the photo


def test_a_typical_photo_is_about_half_a_megabyte_or_less() -> None:
    camera = FakeCamera(still_size=(4608, 2592), rotation=90)
    camera.start()
    out = framer().compose(camera.capture_still(), 2048, 85)
    assert 50_000 < out.bytes < 1_500_000


def test_placeholder_frame_asset_matches_generator() -> None:
    frame = Image.open(DEFAULT_FRAME)
    assert frame.size == (1152, 2048) and frame.mode == "RGBA"
    assert frame.getpixel((576, 1000))[3] == 0  # transparent middle
    assert draw_placeholder_frame().size == frame.size


def test_rotation() -> None:
    image = Image.new("RGB", (40, 20))
    assert rotate(image, 0).size == (40, 20)
    assert rotate(image, 90).size == (20, 40)
    assert rotate(image, 180).size == (40, 20)
    assert rotate(image, 270).size == (20, 40)
    marked = Image.new("RGB", (4, 2))
    marked.putpixel((0, 0), (255, 0, 0))
    # 90 degrees clockwise moves the top-left pixel to the top-right.
    assert rotate(marked, 90).getpixel((1, 0)) == (255, 0, 0)
