"""Stage: validate the exported assets (MuJoCo load+smoke sim, USD load, geometry)."""
from __future__ import annotations

import json
import time
from pathlib import Path

import numpy as np
import trimesh

from .common import (
    fail,
    job_dir,
    read_json,
    stage_config,
    succeed,
)


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    coacd = read_json(job / "coacd.json")
    physics = read_json(job / "physics.json")
    scale = read_json(job / "scale.json")
    export = read_json(job / "export.json")

    start = time.monotonic()
    checks: list[dict] = []
    statuses = {"pass": 0, "warn": 0, "fail": 0}

    def add(check_id, result, detail):
        checks.append({"id": check_id, "result": result, "detail": detail})
        statuses[result] = statuses.get(result, 0) + 1

    # --- Geometry checks ---
    mesh = trimesh.load(scale["scaled_obj"])
    if len(mesh.faces) == 0:
        add("geometry-faces", "fail", "scaled mesh has no faces")
    else:
        add("geometry-faces", "pass", f"{len(mesh.faces)} triangles")
    if physics["mass_kg"] > 0:
        add("mass-positive", "pass", f"mass = {physics['mass_kg']} kg")
    else:
        add("mass-positive", "fail", "mass <= 0")
    if all(p > 0 for p in physics["principal_inertia_kg_m2"]) and all(
        np.isfinite(p) for p in physics["principal_inertia_kg_m2"]
    ):
        add("inertia-valid", "pass", f"I = {physics['principal_inertia_kg_m2']}")
    else:
        add("inertia-valid", "fail", "inertia not finite/positive")
    if coacd["total_hulls"] <= cfg.get("max_hulls", 32):
        add("hull-count", "pass", f"{coacd['total_hulls']} hulls")
    else:
        add("hull-count", "fail", f"{coacd['total_hulls']} hulls > limit")

    # --- Convexity check (tolerant: hull volume == its convex-hull volume) ---
    nonconvex = 0
    for h in coacd["collision_hulls"]:
        hull = trimesh.load(job / h["obj"])
        try:
            ch = trimesh.convex.convex_hull(hull)
            ratio = ch.volume / hull.volume if hull.volume > 0 else 1.0
            if ratio > 1.001:
                nonconvex += 1
        except Exception:  # noqa: BLE001
            nonconvex += 1
    if nonconvex == 0:
        add("hulls-convex", "pass", "all hulls convex")
    else:
        add("hulls-convex", "warn", f"{nonconvex} hulls not convex")

    # --- MuJoCo validation ---
    import mujoco

    mjcf_model = job / "export" / "mjcf" / "model.xml"
    try:
        model = mujoco.MjModel.from_xml_path(str(mjcf_model))
        add("mjcf-loads", "pass", "MuJoCo loaded model.xml")
    except Exception as e:  # noqa: BLE001
        add("mjcf-loads", "fail", f"MuJoCo load failed: {e}")
        model = None

    if model is not None:
        # Smoke test: drop from small height, check no NaN/explosion
        data = mujoco.MjData(model)
        mujoco.mj_resetData(model, data)
        data.qpos[0] = 0.0
        data.qpos[1] = 0.0
        data.qpos[2] = 0.1  # 10 cm above ground
        try:
            exploded = False
            for _ in range(120):  # 2 s at 60 Hz
                mujoco.mj_step(model, data)
                if not np.isfinite(data.qpos).all() or not np.isfinite(data.qvel).all():
                    exploded = True
                    break
                if data.qpos[2] < -1.0:
                    exploded = True
                    break
            if exploded:
                add("mjcf-smoke", "fail", "simulation produced NaN or fell through floor")
            else:
                add("mjcf-smoke", "pass", "120 steps stable, no NaN")
        except Exception as e:  # noqa: BLE001
            add("mjcf-smoke", "fail", f"simulation error: {e}")

    # --- USD validation ---
    from pxr import Usd, UsdPhysics

    usd_path = job / "export" / "usd" / "asset.usda"
    try:
        stage = Usd.Stage.Open(str(usd_path))
        add("usd-loads", "pass", "USD stage opened")
        root = stage.GetPseudoRoot()
        has_physics = any(UsdPhysics.RigidBodyAPI(p.GetPrim()) for p in root.GetChildren())
        if has_physics:
            add("usd-physics-api", "pass", "RigidBodyAPI present")
        else:
            add("usd-physics-api", "warn", "no RigidBodyAPI found on root prims")
    except Exception as e:  # noqa: BLE001
        add("usd-loads", "fail", f"USD open failed: {e}")

    status = "FAIL" if statuses["fail"] else ("WARN" if statuses["warn"] else "PASS")
    succeed(
        "validate",
        {
            "status": status,
            "passed": statuses["pass"],
            "failed": statuses["fail"],
            "warnings": statuses["warn"],
            "checks": checks,
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
