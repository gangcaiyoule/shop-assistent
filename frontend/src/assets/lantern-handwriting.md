# Welcome logo handwriting

Source: user-provided Doubao AI-generated `lantern-handwriting-1080p.mp4`.
Original SHA256: `5669593162a5f1851ca3748e50f521503966e3b513c20b0c6b21c49a7a5f5935`.
This replaces the previous three-dimensional lantern background artwork.

The six-second, 30 fps source is cropped to a fixed 900 × 324 region and resized
to 600 × 216. A lossless still of its completed lettering provides an identical
static fallback. No particle conversion or added rotation is applied.

Run `python scripts/prepare-handwriting.py SOURCE.mp4 --ffmpeg PATH` to rebuild.
The script prints the original SHA256 for provenance checks.

The welcome mark plays after 600 ms, rests on its completed still, and replays
on blank home clicks or after 45 idle seconds. Focused input, drafts, hidden
pages, reduced motion, and leaving the welcome screen stop playback. Under
reduced motion the video is never requested. Playback and download failures
leave the still visible. The video is silent and has no interactive controls.
