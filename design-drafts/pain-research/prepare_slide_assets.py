# -*- coding: utf-8 -*-
"""Prepare the three note screenshots for the native PPTX slide.

The web draft rounds each screenshot to 11 CSS px and adds a 1 CSS px warm
hairline. PPTX pictures do not expose rounded corners, so the rounding and ring
are baked into crisp 2x PNGs on the slide's paper colour.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parent
ASSETS = ROOT / "assets"
BG = (0xED, 0xE9, 0xE1)

# (source, output, display width in CSS px, display height in CSS px)
ITEMS = [
    ("note1.png", "ppt-note1.png", 648, 395),
    ("note2.png", "ppt-note2.png", 532, 395),
    ("note3.png", "ppt-note3.png", 531, 395),
]
SCALE = 2
RADIUS = 11 * SCALE
RING_WIDTH = 1 * SCALE


def make_card(src: Path, dst: Path, width: int, height: int) -> None:
    w, h = width * SCALE, height * SCALE
    with Image.open(src).convert("RGBA") as source:
        resized = ImageOps.fit(source, (w, h), method=Image.Resampling.LANCZOS, centering=(0.5, 0.5))

    # Rounded mask for the photo itself.
    mask = Image.new("L", (w, h), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle((0, 0, w - 1, h - 1), radius=RADIUS, fill=255)

    card = Image.new("RGBA", (w, h), BG + (255,))
    card.paste(resized, (0, 0), mask)

    # Hairline ring, blended into the paper so the edge stays soft.
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    ring_draw = ImageDraw.Draw(overlay)
    ring_draw.rounded_rectangle(
        (RING_WIDTH // 2, RING_WIDTH // 2, w - 1 - RING_WIDTH // 2, h - 1 - RING_WIDTH // 2),
        radius=RADIUS,
        outline=(20, 20, 15, 28),
        width=RING_WIDTH,
    )
    card = Image.alpha_composite(card, overlay).convert("RGB")
    card.save(dst, optimize=True)
    print(f"{dst.name}: {card.size[0]}x{card.size[1]} ({dst.stat().st_size} bytes)")


if __name__ == "__main__":
    for src_name, out_name, width, height in ITEMS:
        make_card(ASSETS / src_name, ASSETS / out_name, width, height)
