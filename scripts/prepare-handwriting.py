"""Convert the user's handwriting video to a Canvas dot atlas (Pillow + FFmpeg)."""
import argparse
import hashlib
import json
import pathlib
import subprocess
from PIL import Image, ImageOps
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('source', type=pathlib.Path)
parser.add_argument('--ffmpeg', default='ffmpeg')
args = parser.parse_args()
target = pathlib.Path(__file__).resolve().parents[1] / 'frontend/src/assets'
width, height, columns, fps = 240, 86, 12, 24
result = subprocess.run([args.ffmpeg, '-v', 'error', '-i', str(args.source), '-an', '-vf', f'fps={fps},crop=900:324:510:378,scale={width}:{height}', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], capture_output=True, check=True)
size = width * height
count = len(result.stdout) // size
atlas = Image.new('L', (width * columns, height * ((count + columns - 1) // columns)))
writing = []
for index in range(count):
    frame = Image.frombytes('L', (width, height), result.stdout[index * size:(index + 1) * size])
    frame = ImageOps.invert(frame).point(lambda value: 0 if value < 10 else value)
    atlas.paste(frame, ((index % columns) * width, (index // columns) * height))
    ink = Image.new('RGBA', (width, height))
    ink.putalpha(frame)
    writing.append(ink)
atlas.convert('RGB').save(target / 'handwriting-atlas.webp', lossless=True, method=6)
# A compact alpha animation for small thinking/tool indicators. CSS supplies the ink color.
# Write for 4.32 seconds, hold the final stroke, then fade before repeating.
durations = [30] * len(writing)
durations[-1] += 600
for step in range(1, 9):
    ink = writing[count - 1].copy()
    ink.putalpha(ink.getchannel('A').point(lambda value: round(value * (1 - step / 8))))
    writing.append(ink)
    durations.append(40)
durations[-1] += 120
writing[0].save(target / 'lantern-handwriting-running.png', save_all=True,
    append_images=writing[1:], duration=durations, loop=0, disposal=0, blend=0, optimize=True)
metadata = dict(width=width, height=height, columns=columns, frames=count, fps=fps, source='User-provided Doubao AI-generated lantern-handwriting-1080p.mp4', sourceSha256=hashlib.sha256(args.source.read_bytes()).hexdigest())
(target / 'handwriting-atlas.json').write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print(f'{count} frames; {(target / "handwriting-atlas.webp").stat().st_size} bytes')
