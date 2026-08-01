"""Stage: compute the uniform metric scale and apply it to the geometry.

`meshy_bbox_raw` is the normalized (Meshy-space) bounding box; the VLM estimates
real-world dimensions. A single uniform scale is derived from the axis ratios
(no non-uniform stretching), with a warning if the axes disagree. The scale is
baked into the GLB vertex buffer (textures preserved) and a scaled processing OBJ
is exported.
"""
from __future__ import annotations

import statistics
import time
from pathlib import Path

import numpy as np
import trimesh

from .common import (
    fail,
    job_dir,
    read_json,
    succeed,
)
from .glb_ops import bake_glb, compose_4x4


def load_world_mesh(path: Path) -> trimesh.Trimesh:
    scene = trimesh.load(str(path), force="scene")
    merged = scene.to_geometry()
    if len(merged.faces) == 0:
        raise ValueError(f"no faces in {path}")
    return merged


def main() -> None:
    job = job_dir()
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

    try:
        S = compose_4x4(np.eye(3) * uniform_scale, np.zeros(3))
        bake_glb(str(glb_in), str(glb_out), S)
        scaled_mesh = load_world_mesh(Path(normalize["processing_obj"]))
        scaled_mesh.apply_transform(S)
        scaled_mesh.export(str(obj_out))
    except Exception as e:  # noqa: BLE001
        fail("scale", f"failed to apply scale: {e}")

    scaled_bbox = [round(float(v), 6) for v in scaled_mesh.extents]
    # Area scales with length squared. Compute it from the already-scaled mesh
    # so downstream consumers never mistake arbitrary-unit area for m^2.
    surface_area_m2 = float(scaled_mesh.area)

    succeed(
        "scale",
        {
            "meshy_bbox_raw": bbox_raw,
            "estimated_real_dimensions": dims,
            "per_axis_ratios": [round(r, 6) for r in ratios],
            "uniform_scale": round(uniform_scale, 9),
            "source": "qwen_vl_estimate",
            "confidence": float(infer["scale_confidence"]),
            "scaled_glb": str(glb_out),
            "scaled_obj": str(obj_out),
            "scaled_bbox": scaled_bbox,
            "surface_area_m2": round(surface_area_m2, 10),
            "warnings": warnings,
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
