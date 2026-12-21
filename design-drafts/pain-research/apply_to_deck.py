# -*- coding: utf-8 -*-
"""Safely apply the new pain-research slide to the live deck.

Snapshots the live file, builds the new 17-page version from that snapshot,
checks that the live file has not changed in the meantime, backs up the
snapshot, and then atomically replaces the live file.
"""
import hashlib
import io
import os
import shutil
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE))
from add_design_slide import build_slide  # noqa: E402
from pptx import Presentation  # noqa: E402

TARGET = ROOT / "docs" / "ppt 讲解思路" / "lantern-deck.pptx"
BACKUP_DIR = HERE / "backup"
STAGED = HERE / "_final-deck-with-new-slide.pptx"


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest().upper()


def main():
    original = TARGET.read_bytes()
    original_hash = sha(original)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")

    prs = Presentation(io.BytesIO(original))
    before = len(prs.slides)
    new_slide = build_slide(prs)
    after = len(prs.slides)
    if (before, after) != (16, 17):
        raise RuntimeError(f"Unexpected slide counts: {before} -> {after}")
    if prs.slides.index(new_slide) != 3:
        raise RuntimeError("New slide is not at page 4")
    if new_slide.shapes[-1].name != "页脚｜LANTERN / 04":
        raise RuntimeError("Unexpected shape order on new slide")

    prs.save(str(STAGED))
    staged_bytes = STAGED.read_bytes()

    # Guard against a concurrent edit between snapshot and replacement.
    if sha(TARGET.read_bytes()) != original_hash:
        raise RuntimeError("Live deck changed while building; no changes written. Re-run on the latest file.")

    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    backup = BACKUP_DIR / f"lantern-deck.before-add-pain-research-{stamp}.pptx"
    shutil.copyfile(TARGET, backup)
    if sha(backup.read_bytes()) != original_hash:
        raise RuntimeError("Backup verification failed; no changes written.")

    os.replace(STAGED, TARGET)
    final_hash = sha(TARGET.read_bytes())
    if final_hash != sha(staged_bytes):
        raise RuntimeError("Final hash mismatch after replacement")

    print(f"backup={backup}")
    print(f"original_sha256={original_hash}")
    print(f"final_sha256={final_hash}")
    print(f"slides={after}; new slide at page 4")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
