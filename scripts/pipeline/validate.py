"""Stage: validate the exported assets (MuJoCo load+smoke sim, USD load, geometry)."""
from __future__ import annotations

import time

import numpy as np
import trimesh

from .common import (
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

    expansion = coacd.get("volume_expansion_ratio")
    if expansion is None:
        add("volume-expansion", "warn", "source volume unavailable")
    elif coacd.get("hull_budget_exhausted"):
        add(
            "volume-expansion",
            "fail",
            f"hull-volume sum difference = {expansion:.1%}; still outside ±20% at 48-hull budget",
        )
    elif expansion > 0.5:
        add("volume-expansion", "fail", f"hull-volume sum expansion = {expansion:.1%} > 50%")
    elif expansion > 0.2 or expansion < -0.2:
        add("volume-expansion", "warn", f"hull-volume sum difference = {expansion:.1%}")
    else:
        add("volume-expansion", "pass", f"hull-volume sum difference = {expansion:.1%}")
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
        # Add a validation-only floor. Exported assets intentionally contain no
        # environment, so the settling test must provide its own counter surface.
        validation_model = mjcf_model.with_name(".validation-model.xml")
        validation_xml = mjcf_model.read_text(encoding="utf-8").replace(
            "  <worldbody>",
            '  <worldbody>\n    <geom name="validation_floor" type="plane" size="2 2 0.1" '
            'friction="0.8 0.01 0.001"/>',
            1,
        )
        try:
            validation_model.write_text(validation_xml, encoding="utf-8")
            drop_model = mujoco.MjModel.from_xml_path(str(validation_model))
            data = mujoco.MjData(drop_model)
            mujoco.mj_resetData(drop_model, data)
            data.qpos[0] = 0.0
            data.qpos[1] = 0.0
            data.qpos[2] = 0.1  # 10 cm above ground
            exploded = False
            max_final_linear = 0.0
            max_final_angular = 0.0
            total_steps = max(1, int(np.ceil(5.0 / drop_model.opt.timestep)))
            settle_window = max(1, int(np.ceil(0.5 / drop_model.opt.timestep)))
            for step in range(total_steps):
                mujoco.mj_step(drop_model, data)
                if not np.isfinite(data.qpos).all() or not np.isfinite(data.qvel).all():
                    exploded = True
                    break
                if data.qpos[2] < -1.0:
                    exploded = True
                    break
                if step >= total_steps - settle_window:
                    max_final_linear = max(max_final_linear, float(np.linalg.norm(data.qvel[:3])))
                    max_final_angular = max(max_final_angular, float(np.linalg.norm(data.qvel[3:6])))
            if exploded:
                add("mjcf-smoke", "fail", "simulation produced NaN or fell through floor")
                add("drop-settles", "fail", "drop simulation did not remain physically stable")
            else:
                add("mjcf-smoke", "pass", f"{total_steps} steps stable, no NaN")
                if max_final_linear <= 0.02 and max_final_angular <= 0.1:
                    add(
                        "drop-settles",
                        "pass",
                        f"settled: linear={max_final_linear:.4f} m/s, angular={max_final_angular:.4f} rad/s",
                    )
                else:
                    add(
                        "drop-settles",
                        "fail",
                        f"not settled after 5 s: linear={max_final_linear:.4f} m/s, "
                        f"angular={max_final_angular:.4f} rad/s",
                    )
        except Exception as e:  # noqa: BLE001
            add("mjcf-smoke", "fail", f"simulation error: {e}")
            add("drop-settles", "fail", f"settling test error: {e}")
        finally:
            validation_model.unlink(missing_ok=True)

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
