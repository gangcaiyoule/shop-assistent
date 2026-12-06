# Dotted background handwriting

Source: user-provided Doubao AI-generated `lantern-handwriting-1080p.mp4`.
The source SHA256 and atlas geometry are recorded in `handwriting-atlas.json`.

The original foreground `lantern-wordmark-hero.png` stays static and unchanged.
A separate Canvas behind the welcome screen draws a large, faint dot rendition
of the source writing, then fades away. There is no added floating or rotation.
The fixed crop preserves the pen path at 24 fps in 240 × 86 sampling cells.
The six-second writing holds briefly and fades within a 6.8-second appearance.
The background spans 64% of the chat area up to 700px, centered slightly above
the welcome content. Secondary text ink at a maximum 8.5% dot opacity keeps
the writing close to the white background, with no change to foreground marks.

Rebuild with Python + Pillow and FFmpeg:
`python scripts/prepare-handwriting.py SOURCE.mp4 --ffmpeg PATH`.

Playback starts only when the user clicks blank home space. There is no timer,
idle autoplay, or draft/focus condition. Clicking controls or selecting text does
not trigger it. Input and further clicks never interrupt or restart a running
appearance. When it finishes the canvas clears and waits for the next click.
Hidden pages, reduced motion, and leaving home stop it; returning does not
restart playback. No video decoder is used at runtime; image or Canvas failure
leaves the static homepage usable.

Validate with `npm run desktop:build` and `node tests/home-wordmark-ui-smoke.mjs`.

## Thinking and tool execution

The same preparation script also exports `lantern-handwriting-running.png`, a
transparent animated PNG. Small `LanternMark` indicators use its alpha as a
CSS mask so the continuous handwriting inherits the surrounding status color.
One cycle writes for about 4.3 seconds, holds for 0.6 seconds, fades, and repeats.
There is no React animation loop. Reduced motion, forced colors, or unsupported
CSS masks select the existing static wordmark. Browser image caching owns the
animation clock, so mounting another indicator need not restart at frame one.

Validate with `node tests/thinking-handwriting-ui-smoke.mjs` after building.
