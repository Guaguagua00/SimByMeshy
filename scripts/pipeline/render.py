"""Stage: render 8 standardized multi-view images with the GPU rasterizer."""
from __future__ import annotations

import time
from pathlib import Path

from PIL import Image

from .common import (
    fail,
    job_dir,
    read_json,
    succeed,
)
from .gl_render import VIEWS, render_views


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
    norm = read_json(job / "normalize.json")
    glb_in = norm.get("normalized_glb")
    if not glb_in or not Path(glb_in).exists():
        fail("render", f"normalized glb not found: {glb_in}")

    start = time.monotonic()
    views_dir = job / "views"
    try:
        render_views(glb_in, views_dir)
    except Exception as e:  # noqa: BLE001
        fail("render", f"GPU render failed: {e}")

    names = ["front", "right", "back", "left", "top", "bottom", "front_3q", "back_3q"]
    sheet = views_dir / "contact_sheet.png"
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
