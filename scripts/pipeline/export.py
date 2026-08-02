"""Stage: export MJCF and OpenUSD asset packages from the shared AssetSpec data."""
from __future__ import annotations

import json
import shutil
import time
import zipfile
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
from .glb_ops import export_textured_obj


def rot_to_quat_wxyz(R: np.ndarray) -> list[float]:
    """Rotation matrix -> quaternion [w, x, y, z] (MuJoCo order)."""
    R = np.asarray(R, dtype=float)
    if abs(np.linalg.det(R) + 1) < 1e-6:
        # reflection: flip one column to make proper rotation
        R = R.copy()
        R[:, 0] *= -1
    q = np.zeros(4)
    tr = np.trace(R)
    if tr > 0:
        s = np.sqrt(tr + 1.0) * 2
        q[0] = 0.25 * s
        q[1] = (R[2, 1] - R[1, 2]) / s
        q[2] = (R[0, 2] - R[2, 0]) / s
        q[3] = (R[1, 0] - R[0, 1]) / s
    else:
        i = int(np.argmax(np.diag(R)))
        j = (i + 1) % 3
        k = (j + 1) % 3
        s = np.sqrt(R[i, i] - R[j, j] - R[k, k] + 1.0) * 2
        q[i + 1] = 0.25 * s
        q[0] = (R[k, j] - R[j, k]) / s
        q[j + 1] = (R[i, k] - R[k, i]) / s
        q[k + 1] = (R[j, i] - R[i, j]) / s
    return [round(float(v), 8) for v in q]


def build_mjcf(job: Path, cfg: dict, scale: dict, coacd: dict, physics: dict, infer: dict) -> Path:
    pkg = job / "export" / "mjcf"
    (pkg / "meshes").mkdir(parents=True, exist_ok=True)
    (pkg / "textures").mkdir(parents=True, exist_ok=True)

    # Visual mesh: texture-preserving OBJ written from the scaled GLB (the
    # "_bake_obj_vertices" approach — geometry baked, UVs/materials preserved).
    tex_file = None
    try:
        export_textured_obj(
            scale["scaled_glb"],
            str(pkg / "meshes" / "visual.obj"),
            str(pkg / "textures" / "base_color.png"),
        )
        tex_file = "base_color.png"
    except Exception:  # noqa: BLE001
        shutil.copy(scale["scaled_obj"], pkg / "meshes" / "visual.obj")

    # Collision meshes
    mesh_names = []
    for h in coacd["collision_hulls"]:
        src = job / h["obj"]
        shutil.copy(src, pkg / "meshes" / f"{h['id']}.obj")
        mesh_names.append((h["id"], h["obj"]))

    com = physics["center_of_mass_m"]
    principal = physics["principal_inertia_kg_m2"]
    axes = physics["principal_axes"]
    R = np.column_stack([np.asarray(a) for a in axes])
    quat = rot_to_quat_wxyz(R)

    friction_s = float(cfg.get("static_friction", 0.5))
    friction_d = float(cfg.get("dynamic_friction", 0.4))
    restitution = float(cfg.get("restitution", 0.15))
    torsional = float(cfg.get("torsional_friction", 0.005))
    rolling = float(cfg.get("rolling_friction", 0.0001))

    lines = []
    lines.append(f'<mujoco model="{cfg.get("asset_name", "asset")}">')
    lines.append('  <compiler angle="degree" meshdir="meshes" texturedir="textures"/>')
    lines.append("  <asset>")
    if tex_file:
        lines.append(f'    <texture name="base" type="2d" file="{tex_file}"/>')
        lines.append('    <material name="visual_mat" texture="base" texrepeat="1 1" texuniform="false"/>')
    else:
        lines.append('    <material name="visual_mat" rgba="0.75 0.75 0.75 1"/>')
    lines.append('    <mesh name="visual" file="visual.obj"/>')
    for hid, _ in mesh_names:
        lines.append(f'    <mesh name="{hid}" file="{hid}.obj"/>')
    lines.append("  </asset>")
    lines.append("  <worldbody>")
    lines.append(f'    <body name="{cfg.get("asset_name", "asset")}" pos="0 0 0">')
    lines.append('      <freejoint/>')
    lines.append(
        '      <geom type="mesh" mesh="visual" material="visual_mat" '
        'group="0" contype="0" conaffinity="0" mass="0"/>'
    )
    # MuJoCo uses soft-contact solref/solimp; the material's restitution is recorded
    # in asset_manifest.json and the USD package (which exposes it natively).
    for hid, _ in mesh_names:
        lines.append(
            f'      <geom type="mesh" mesh="{hid}" '
            'group="3" rgba="0.20 0.55 0.95 0.35" '
            f'friction="{friction_s} {torsional} {rolling}" '
            f'condim="3"/>'
        )
    lines.append(
        f'      <inertial pos="{com[0]} {com[1]} {com[2]}" '
        f'mass="{physics["mass_kg"]}" '
        f'diaginertia="{principal[0]} {principal[1]} {principal[2]}" '
        f'quat="{quat[0]} {quat[1]} {quat[2]} {quat[3]}"/>'
    )
    lines.append("    </body>")
    lines.append("  </worldbody>")
    lines.append("</mujoco>")

    model_xml = pkg / "model.xml"
    model_xml.write_text("\n".join(lines), encoding="utf-8")

    manifest = {
        "schema_version": "0.1",
        "asset_name": cfg.get("asset_name", "asset"),
        "units": {"length": "meter", "mass": "kilogram"},
        "contact": {
            "static_friction": friction_s,
            "dynamic_friction": friction_d,
            "restitution": restitution,
            "torsional_friction": torsional,
            "rolling_friction": rolling,
            "counter_material": cfg.get("counter_material", "concrete.default"),
            "note": "MuJoCo uses soft-contact solref/solimp; restitution is metadata "
                    "here and natively expressed in the USD package.",
        },
        "meshes": {
            "visual": {
                "path": "meshes/visual.obj",
                "mjcf_geom_group": 0,
                "collision_enabled": False,
            },
            "collision": {
                "paths": [f"meshes/{hid}.obj" for hid, _ in mesh_names],
                "mjcf_geom_group": 3,
                "visible_by_default": False,
            },
        },
        "texture": tex_file,
    }
    (pkg / "asset_manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    return pkg


def build_usd(job: Path, cfg: dict, scale: dict, coacd: dict, physics: dict) -> Path:
    from pxr import Sdf, Usd, UsdGeom, UsdPhysics, UsdShade

    pkg = job / "export" / "usd"
    (pkg / "geometry").mkdir(parents=True, exist_ok=True)
    stage = Usd.Stage.CreateNew(str(pkg / "asset.usda"))
    stage.SetMetadata("metersPerUnit", 1.0)
    stage.SetMetadata("upAxis", "Z")

    root_path = f"/{cfg.get('asset_name', 'asset')}"
    root = UsdGeom.Xform.Define(stage, root_path)
    UsdPhysics.RigidBodyAPI.Apply(root.GetPrim())
    UsdPhysics.MassAPI.Apply(root.GetPrim())
    UsdPhysics.MassAPI(root.GetPrim()).CreateMassAttr().Set(float(physics["mass_kg"]))
    com = physics["center_of_mass_m"]
    try:
        UsdPhysics.MassAPI(root.GetPrim()).CreateCenterOfMassAttr().Set(
            (float(com[0]), float(com[1]), float(com[2]))
        )
    except Exception:  # noqa: BLE001
        # Some builds type centerOfMass as GfVec3f; try again explicitly.
        from pxr import Gf

        UsdPhysics.MassAPI(root.GetPrim()).CreateCenterOfMassAttr().Set(
            Gf.Vec3f(float(com[0]), float(com[1]), float(com[2]))
        )

    # Keep render and collision geometry in separate hierarchy branches. Render
    # geometry is visible by default; collision geometry remains active for
    # physics but is hidden until explicitly enabled for debugging.
    visuals_path = root_path + "/visuals"
    visuals = UsdGeom.Xform.Define(stage, visuals_path)
    UsdGeom.Imageable(visuals.GetPrim()).CreatePurposeAttr().Set(UsdGeom.Tokens.render)
    collisions_path = root_path + "/collisions"
    collisions = UsdGeom.Xform.Define(stage, collisions_path)
    collision_imageable = UsdGeom.Imageable(collisions.GetPrim())
    collision_imageable.CreatePurposeAttr().Set(UsdGeom.Tokens.guide)
    collision_imageable.CreateVisibilityAttr().Set(UsdGeom.Tokens.invisible)

    # Visual mesh
    visual_mesh = trimesh.load(scale["scaled_obj"])
    visual_path = visuals_path + "/mesh"
    vis = UsdGeom.Mesh.Define(stage, visual_path)
    verts = visual_mesh.vertices
    faces = visual_mesh.faces
    vis.CreatePointsAttr().Set([tuple(map(float, v)) for v in verts])
    vis.CreateFaceVertexCountsAttr().Set([3] * len(faces))
    vis.CreateFaceVertexIndicesAttr().Set([int(i) for i in faces.flatten()])
    vis.CreateSubdivisionSchemeAttr().Set("none")
    UsdGeom.Imageable(vis.GetPrim()).CreatePurposeAttr().Set(UsdGeom.Tokens.render)
    UsdGeom.Imageable(vis.GetPrim()).CreateVisibilityAttr().Set(UsdGeom.Tokens.inherited)

    # Collision hulls
    for h in coacd["collision_hulls"]:
        hull = trimesh.load(job / h["obj"])
        hull_path = f"{collisions_path}/{h['id']}"
        gm = UsdGeom.Mesh.Define(stage, hull_path)
        gm.CreatePointsAttr().Set([tuple(map(float, v)) for v in hull.vertices])
        gm.CreateFaceVertexCountsAttr().Set([3] * len(hull.faces))
        gm.CreateFaceVertexIndicesAttr().Set([int(i) for i in hull.faces.flatten()])
        gm.CreateSubdivisionSchemeAttr().Set("none")
        col = UsdPhysics.CollisionAPI.Apply(gm.GetPrim())
        # Explicit convex hull collision (declared; runtime must honor it)
        col.CreateCollisionEnabledAttr().Set(True)
        gm.GetPrim().CreateAttribute("physics:collisionMode", Sdf.ValueTypeNames.Token).Set("convexHull")
        UsdGeom.Imageable(gm.GetPrim()).CreatePurposeAttr().Set(UsdGeom.Tokens.guide)

    # Physics material
    mat_path = root_path + "/PhysicsMaterial"
    shade_mat = UsdShade.Material.Define(stage, mat_path)
    physics_mat = UsdPhysics.MaterialAPI.Apply(shade_mat.GetPrim())
    physics_mat.CreateStaticFrictionAttr().Set(float(cfg.get("static_friction", 0.5)))
    physics_mat.CreateDynamicFrictionAttr().Set(float(cfg.get("dynamic_friction", 0.4)))
    physics_mat.CreateRestitutionAttr().Set(float(cfg.get("restitution", 0.15)))

    for h in coacd["collision_hulls"]:
        hull_path = f"{collisions_path}/{h['id']}"
        prim = stage.GetPrimAtPath(hull_path)
        binding = UsdShade.MaterialBindingAPI.Apply(prim)
        binding.Bind(shade_mat)

    stage.GetRootLayer().Save()
    return pkg


def zip_pkg(pkg: Path) -> Path:
    zpath = pkg.with_suffix(".zip")
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as zf:
        for f in sorted(pkg.rglob("*")):
            if f.is_file():
                zf.write(f, f.relative_to(pkg))
    return zpath


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    scale = read_json(job / "scale.json")
    coacd = read_json(job / "coacd.json")
    physics = read_json(job / "physics.json")
    infer = read_json(job / "infer.json")

    start = time.monotonic()
    try:
        mjcf_pkg = build_mjcf(job, cfg, scale, coacd, physics, infer)
        usd_pkg = build_usd(job, cfg, scale, coacd, physics)
        mjcf_zip = zip_pkg(mjcf_pkg)
        usd_zip = zip_pkg(usd_pkg)
    except Exception as e:  # noqa: BLE001
        fail("export", f"export failed: {e}")

    succeed(
        "export",
        {
            "mjcf_package": str(mjcf_zip),
            "usd_package": str(usd_zip),
            "mjcf_model": "export/mjcf/model.xml",
            "usd_stage": "export/usd/asset.usda",
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
