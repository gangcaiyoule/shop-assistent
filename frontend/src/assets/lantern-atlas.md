# Home lantern artwork

Source: user-provided `三维提灯动画生成.mp4`, generated with Doubao AI.
The source hash and frame geometry are recorded in `lantern-atlas.json`.
This is AI-generated artwork; the original video is retained by the user outside the repository.

`scripts/prepare-lantern-atlas.py` samples the central lantern at 24 fps into a
lossless WebP data atlas. Red stores body coverage, green stores warm flame
coverage. The fixed crop selects the central object, without surrounding video
labels. Preserve this source attribution when reusing the processed artwork.

The homepage draws dots from the atlas using Canvas 2D, adds a small hanging
rotation and upward movement, and fades the six-second appearance in and out.
It plays after four idle seconds and subsequently after 45 seconds of rest, or
on blank-space clicks. Focused input, drafts, hidden pages, reduced motion, and
leaving the home suspend or remove it. No model request or runtime video
decoding is required. Asset failures leave the ordinary homepage usable.

Rebuild from the original with Python + Pillow and an FFmpeg executable:

```sh
python scripts/prepare-lantern-atlas.py SOURCE.mp4 --ffmpeg PATH_TO_FFMPEG
```

Validate after `npm run desktop:build` with:

```sh
node tests/home-lantern-ui-smoke.mjs
```
