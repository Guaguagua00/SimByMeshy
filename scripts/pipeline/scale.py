"""Stage: compute the uniform metric scale and apply it to the geometry.

`meshy_bbox_raw` is the normalized (Meshy-space) bounding box; the VLM estimates
real-world dimensions. A single uniform scale is derived from the axis ratios
(no non-uniform stretching), with a warning if the axes disagree.
"""
from __future__ import annotations

import json
import statistics
import subprocess
import time
from pathlib import Path

import trimesh

from .common import (
    PROJECT_ROOT,
    fail,
    get_env,
    job_dir,
    read_json,
    stage_config,
    succeed,
)


def apply_scale_blender(cfg: dict, glb_in: Path, glb_out: Path, obj_out: Path, scale: float) -> dict:
    blender = get_env("BLENDER_BIN") or cfg.get("blender_bin")
    if not blender or not Path(blender).exists():
        fail("scale", f"BLENDER_BIN not found: {blender}")
    script = PROJECT_ROOT / "scripts" / "blender" / "scale_glb.py"
    cmd = [blender, "--background", "--python", str(script), "--", str(glb_in), str(glb_out), str(obj_out), str(scale)]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    for line in reversed((proc.stdout or "").splitlines()):
        line = line.strip()
        if line.startswith("SCALE_REPORT "):
            return json.loads(line[len("SCALE_REPORT "):])
    if proc.returncode != 0:
        fail("scale", f"Blender failed: {(proc.stderr or proc.stdout or '')[:800]}")
    fail("scale", f"no report from Blender: {(proc.stdout or '')[:800]}")


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    normalize = read_json(job / "normalize.json")
    infer = read_json(job / "infer.json")

    start = time.monotonic()
    bbox_raw = [float(v) for v in normalize["bbox_raw"]]
    dims = infer["dimensions_m"]
    warnings: list[str] = []

    # Per-axis scale ratios (meters per meshy-unit)
    ratios = [dims[k] / bbox_raw[i] for i, k in enumerate(("x", "y", "z"))]
    uniform_scale = statistics.median(ratios)
    spread = max(ratios) / max(min(ratios), 1e-9)
    if spread > 1.15:
        warnings.append(
            f"axis scale ratios differ by {spread:.2f}x; using uniform scale {uniform_scale:.6f}"
        )

    glb_in = Path(normalize["normalized_glb"])
    scaled_dir = job / "scaled"
    glb_out = scaled_dir / "model.glb"
    obj_out = scaled_dir / "processing.obj"

    report = apply_scale_blender(cfg, glb_in, glb_out, obj_out, uniform_scale)
    scaled_mesh = trimesh.load(obj_out)
    scaled_bbox = [float(v) for v in report.get("extents", scaled_mesh.extents)]

    succeed(
        "scale",
        {
            "meshy_bbox_raw": bbox_raw,
            "estimated_real_dimensions": dims,
            "per_axis_ratios": [round(r, 6) for r in ratios],
            "uniform_scale": uniform_scale,
            "source": "qwen_vl_estimate",
            "confidence": float(infer["scale_confidence"]),
            "scaled_glb": str(glb_out),
            "scaled_obj": str(obj_out),
            "scaled_bbox": scaled_bbox,
            "warnings": warnings,
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
