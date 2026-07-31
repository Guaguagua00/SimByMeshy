"""Stage: render 8 standardized multi-view images from the normalized GLB."""
from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path

from PIL import Image

from .common import (
    PROJECT_ROOT,
    fail,
    get_env,
    job_dir,
    stage_config,
    succeed,
)


def run_blender(cfg: dict, args: list[str]) -> None:
    blender = get_env("BLENDER_BIN") or cfg.get("blender_bin")
    if not blender or not Path(blender).exists():
        fail("render", f"BLENDER_BIN not found: {blender}")
    script = PROJECT_ROOT / "scripts" / "blender" / args[0]
    cmd = [blender, "--background", "--python", str(script), "--", *args[1:]]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    if proc.returncode != 0:
        fail("render", f"Blender failed: {(proc.stderr or proc.stdout or '')[:800]}")
    if "RENDER_DONE" not in proc.stdout:
        fail("render", f"render did not complete: {(proc.stdout or '')[:800]}")


def build_contact_sheet(view_dir: Path, names: list[str], out: Path) -> None:
    imgs = []
    for n in names:
        p = view_dir / f"{n}.png"
        if p.exists():
            imgs.append(Image.open(p).convert("RGB"))
    if not imgs:
        fail("render", "no rendered views found")
    cols = 4
    rows = (len(imgs) + cols - 1) // cols
    w, h = imgs[0].size
    sheet = Image.new("RGB", (cols * w, rows * h), (16, 16, 20))
    for i, img in enumerate(imgs):
        sheet.paste(img, ((i % cols) * w, (i // cols) * h))
    sheet.save(out)


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    norm = json.loads((job / "normalize.json").read_text(encoding="utf-8"))
    glb_in = norm.get("normalized_glb")
    if not glb_in or not Path(glb_in).exists():
        fail("render", f"normalized glb not found: {glb_in}")

    start = time.monotonic()
    views_dir = job / "views"
    run_blender(cfg, ["render_views.py", str(glb_in), str(views_dir), "512", "512"])

    names = ["front", "right", "back", "left", "top", "bottom", "front_3q", "back_3q"]
    sheet = job / "views" / "contact_sheet.png"
    build_contact_sheet(views_dir, names, sheet)

    succeed(
        "render",
        {
            "views": [f"views/{n}.png" for n in names],
            "contact_sheet": str(sheet),
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
