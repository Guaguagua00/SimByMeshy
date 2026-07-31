"""Stage: normalize the raw Meshy GLB (meters, Z-up, grounded, centered).

Runs Blender to bake transforms and export a texture-preserving GLB plus a
geometry-only OBJ, then computes a trimesh geometry report.
"""
from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path

import trimesh

from .common import (
    PROJECT_ROOT,
    fail,
    get_env,
    http_request,
    job_dir,
    stage_config,
    succeed,
)


def run_blender(cfg: dict, args: list[str]) -> dict:
    blender = get_env("BLENDER_BIN") or cfg.get("blender_bin")
    if not blender or not Path(blender).exists():
        fail("normalize", f"BLENDER_BIN not found: {blender}")
    script = PROJECT_ROOT / "scripts" / "blender" / args[0]
    cmd = [blender, "--background", "--python", str(script), "--", *args[1:]]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    # Parse the JSON report line we print from Blender
    for line in reversed((proc.stdout or "").splitlines()):
        line = line.strip()
        if line.startswith("NORMALIZE_REPORT "):
            return json.loads(line[len("NORMALIZE_REPORT "):])
    if proc.returncode != 0:
        fail("normalize", f"Blender failed: {(proc.stderr or proc.stdout or '')[:800]}")
    fail("normalize", f"no report from Blender: {(proc.stdout or '')[:800]}")


def trimesh_report(obj_path: Path) -> dict:
    mesh = trimesh.load(obj_path)
    report = {
        "triangles": int(len(mesh.faces)),
        "vertices": int(len(mesh.vertices)),
        "connected_components": int(len(mesh.split(only_watertight=False))) if len(mesh.faces) else 0,
        "watertight": bool(mesh.is_watertight),
    }
    if mesh.is_watertight:
        report["volume_m3"] = float(mesh.volume)
        report["surface_area_m2"] = float(mesh.area)
    else:
        report["volume_m3"] = None
        report["surface_area_m2"] = float(mesh.area)
    return report


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    meshy = stage_config_json(job, "meshy")
    glb_in = meshy.get("artifacts", {}).get("glb")
    if not glb_in or not Path(glb_in).exists():
        fail("normalize", f"meshy glb not found: {glb_in}")

    start = time.monotonic()
    normalized_dir = job / "normalized"
    glb_out = normalized_dir / "model.glb"
    obj_out = normalized_dir / "processing.obj"

    report = run_blender(
        cfg,
        ["normalize_glb.py", str(glb_in), str(glb_out), str(obj_out)],
    )
    geo = trimesh_report(obj_out)

    succeed(
        "normalize",
        {
            "normalized_glb": str(glb_out),
            "processing_obj": str(obj_out),
            "bbox_raw": report.get("extents"),
            "bounds_min": report.get("bounds_min"),
            "bounds_max": report.get("bounds_max"),
            "geometry": geo,
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


def stage_config_json(job: Path, stage: str) -> dict:
    import json

    p = job / f"{stage}.json"
    with open(p, encoding="utf-8") as f:
        return json.load(f)


if __name__ == "__main__":
    main()
