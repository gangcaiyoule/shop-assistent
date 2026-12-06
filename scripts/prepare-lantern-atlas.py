"""Build the home artwork from the user-supplied Doubao video (Pillow + FFmpeg).

Usage: python scripts/prepare-lantern-atlas.py SOURCE.mp4 --ffmpeg PATH
The atlas stores dot coverage in red and warm flame coverage in green.
"""
import argparse
import hashlib
import json
import pathlib
import subprocess

from PIL import Image

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('source', type=pathlib.Path)
parser.add_argument('--ffmpeg', default='ffmpeg')
args = parser.parse_args()
target = pathlib.Path(__file__).resolve().parents[1] / 'frontend/src/assets'
width, height, columns, fps = 96, 168, 12, 24
# Fixed central crop of this 1280x720 source, excluding surrounding platform labels.
result = subprocess.run([args.ffmpeg, '-v', 'error', '-i', str(args.source),
    '-an', '-vf', f'fps={fps},crop=400:700:440:0,scale={width}:{height}',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], capture_output=True, check=True)
size = width * height * 3
count = len(result.stdout) // size
atlas = Image.new('RGB', (width * columns, height * ((count + columns - 1) // columns)))
for index in range(count):
    frame = Image.frombytes('RGB', (width, height), result.stdout[index * size:(index + 1) * size])
    encoded = []
    for red, green, blue in frame.getdata():
        luminance = red * .2126 + green * .7152 + blue * .0722
        coverage = max(0, min(1, (238 - luminance - 14) / 210))
        flame = max(0, min(1, (red - blue - 15) / 80)) * max(0, min(1, (red - 120) / 100))
        encoded.append((round(coverage * 31) * 8, round(flame * 31) * 8, 0))
    frame.putdata(encoded)
    atlas.paste(frame, ((index % columns) * width, (index // columns) * height))
atlas.save(target / 'lantern-atlas.webp', lossless=True, method=6)
metadata = dict(width=width, height=height, columns=columns, frames=count, fps=fps,
    source='User-supplied Doubao AI generated video: 三维提灯动画生成.mp4',
    sourceSha256=hashlib.sha256(args.source.read_bytes()).hexdigest())
(target / 'lantern-atlas.json').write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print(f'{count} frames; {atlas.size}; {(target / "lantern-atlas.webp").stat().st_size} bytes')
