"""Prepare the user-supplied 1080p handwriting video. Requires FFmpeg.

python scripts/prepare-handwriting.py SOURCE.mp4 --ffmpeg PATH
"""
import argparse
import hashlib
import pathlib
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('source', type=pathlib.Path)
parser.add_argument('--ffmpeg', default='ffmpeg')
args = parser.parse_args()
target = pathlib.Path(__file__).resolve().parents[1] / 'frontend/src/assets'
# Locked crop across every frame keeps the writing anchored, with room for flourishes.
filters = 'crop=900:324:510:378,scale=600:216'
subprocess.run([args.ffmpeg, '-v', 'error', '-y', '-i', str(args.source),
    '-an', '-vf', filters, '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', str(target / 'lantern-handwriting.mp4')], check=True)
subprocess.run([args.ffmpeg, '-v', 'error', '-y', '-ss', '5.5', '-i', str(args.source),
    '-vf', filters, '-frames:v', '1', '-c:v', 'libwebp', '-lossless', '1',
    str(target / 'lantern-handwriting-still.webp')], check=True)
print('Source SHA256:', hashlib.sha256(args.source.read_bytes()).hexdigest())
