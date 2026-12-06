# Dotted background handwriting

Source: user-provided Doubao AI-generated `lantern-handwriting-1080p.mp4`.
The source SHA256 and atlas geometry are recorded in `handwriting-atlas.json`.

The original foreground `lantern-wordmark-hero.png` stays static and unchanged.
A separate Canvas behind the welcome screen draws a large, faint dot rendition
of the source writing, then fades away. There is no added floating or rotation.
The fixed crop preserves the pen path at 24 fps in 240 × 86 sampling cells.
The six-second writing holds briefly and fades within a 6.8-second appearance.

Rebuild with Python + Pillow and FFmpeg:
`python scripts/prepare-handwriting.py SOURCE.mp4 --ffmpeg PATH`.

Playback begins after four idle seconds, or on a blank-space click. There is a
45-second rest between automatic appearances. Focused input and drafts block
new appearances while the current writing finishes naturally. Hidden pages,
reduced motion, and leaving home stop it. No video decoder is used at
runtime; image or Canvas failure leaves the static homepage usable.

Validate with `npm run desktop:build` and `node tests/home-wordmark-ui-smoke.mjs`.
