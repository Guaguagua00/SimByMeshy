"""Stage: normalize the raw Meshy GLB (meters, Z-up, grounded, centered).

Bakes the coordinate transform directly into the GLB vertex buffer via pygltflib
so textures are preserved exactly (no Blender required). Also exports a
geometry-only processing OBJ and a trimesh geometry report.
"""
from __future__ import annotations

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
from .glb_ops import bake_glb, compose_4x4, yup_to_zup


def trimesh_report(obj_path: Path) -> dict:
    mesh = trimesh.load(obj_path)
    report = {
        "triangles": int(len(mesh.faces)),
        "vertices": int(len(mesh.vertices)),
        "connected_components": int(len(mesh.split(only_watertight=False))) if len(mesh.faces) else 0,
        "watertight": bool(mesh.is_watertight),
    }
    if mesh.is_watertight and mesh.volume > 0:
        report["volume_units3"] = float(mesh.volume)
    else:
        report["volume_units3"] = None
    report["surface_area_units2"] = float(mesh.area)
    return report


def load_world_mesh(path: Path) -> trimesh.Trimesh:
    scene = trimesh.load(str(path), force="scene")
    merged = scene.to_geometry()
    if len(merged.faces) == 0:
        raise ValueError(f"no faces in {path}")
    return merged


def main() -> None:
    job = job_dir()
    meshy = read_json(job / "meshy.json")
    glb_in = Path(meshy["artifacts"]["glb"])
    processing_in = Path(meshy["artifacts"].get("obj") or glb_in)
    if not glb_in.exists():
        fail("normalize", f"meshy glb not found: {glb_in}")

    start = time.monotonic()
    try:
        # Prefer Meshy's geometry-only OBJ for analysis. Converting a textured
        # GLB scene with trimesh may deepcopy decoded multi-megapixel textures
        # and exhaust memory before normalization even starts.
        merged = load_world_mesh(processing_in)
        R = yup_to_zup()
        v_rot = np.asarray(merged.vertices, dtype=float) @ R.T
        lo = v_rot.min(axis=0)
        hi = v_rot.max(axis=0)
        M = compose_4x4(
            R,
            np.array([-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2]]),
        )
    except Exception as e:  # noqa: BLE001
        fail("normalize", f"failed to analyze raw mesh: {e}")

    normalized_dir = job / "normalized"
    glb_out = normalized_dir / "model.glb"
    obj_out = normalized_dir / "processing.obj"
    try:
        bake_glb(str(glb_in), str(glb_out), M)
        baked = merged.copy()
        baked.apply_transform(M)
        baked.export(str(obj_out))
    except Exception as e:  # noqa: BLE001
        fail("normalize", f"failed to bake normalized GLB: {e}")

    geo = trimesh_report(obj_out)

    succeed(
        "normalize",
        {
            "normalized_glb": str(glb_out),
            "processing_obj": str(obj_out),
            "bbox_raw": [round(float(v), 6) for v in (hi - lo)],
            "bounds_min": [round(float(v), 6) for v in lo],
            "bounds_max": [round(float(v), 6) for v in hi],
            "geometry": geo,
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
