"""Turn the black-on-white Lantern wordmark into tight, transparent assets."""
from PIL import Image

src = Image.open("mockup/lantern-logo.png").convert("RGB")
w, h = src.size

rgba = Image.new("RGBA", src.size)
src_px = src.load()
out = rgba.load()
for y in range(h):
    for x in range(w):
        r, g, b = src_px[x, y]
        lum = min(r, g, b)
        alpha = 255 - lum
        if alpha <= 2:
            out[x, y] = (0, 0, 0, 0)
        else:
            out[x, y] = (0, 0, 0, alpha)

bbox = rgba.getchannel("A").point(lambda a: 255 if a > 12 else 0).getbbox()
print("source", src.size, "ink bbox", bbox)
tight = rgba.crop(bbox)
print("tight", tight.size)

# A hair of breathing room so CSS heights map to the rendered glyph, not the trim.
pad = 6
canvas = Image.new("RGBA", (tight.width + pad * 2, tight.height + pad * 2), (0, 0, 0, 0))
canvas.paste(tight, (pad, pad))
canvas.save("mockup/lantern-wordmark.png")

# Same art inverted, for dark surfaces.
white = Image.new("RGBA", canvas.size)
cpx, wpx = canvas.load(), white.load()
for y in range(canvas.height):
    for x in range(canvas.width):
        a = cpx[x, y][3]
        wpx[x, y] = (255, 255, 255, a)
white.save("mockup/lantern-wordmark-light.png")

# Pre-rendered sizes: Chromium's own downscale from 693px looks soft at 30px,
# so bake the reduction with LANCZOS and let CSS do at most a 2x reduction.
for target_h, name in ((120, "lantern-wordmark-120.png"), (176, "lantern-wordmark-176.png")):
    w2 = round(canvas.width * target_h / canvas.height)
    canvas.resize((w2, target_h), Image.LANCZOS).save(f"mockup/{name}")
    print("sized", name, (w2, target_h))
print("done", canvas.size)
