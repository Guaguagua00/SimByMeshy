"""Stage: CoACD convex decomposition of the scaled processing mesh.

Writes per-hull OBJ files, a compound collision GLB, a hull-union volume report,
and a collision overlay preview.
"""
from __future__ import annotations

import time
from pathlib import Path

import coacd
import numpy as np
import trimesh
from scipy.spatial import ConvexHull

from .common import (
    fail,
    job_dir,
    read_json,
    stage_config,
    succeed,
)

MAX_HULLS = 32


def hull_volume(v) -> float:
    if len(v) < 4:
        return 0.0
    return float(ConvexHull(v).volume)


def decimate(mesh: trimesh.Trimesh, target_faces: int) -> trimesh.Trimesh:
    """Reduce face count with VTK quadric edge collapse (via pyvista).

    VTK decimation is much cleaner than fast-simplification at aggressive ratios:
    a badly-decimated mesh fragments into dozens of convex hulls, which makes
    CoACD dramatically slower. Falls back to fast-simplification if pyvista is
    unavailable.
    """
    if len(mesh.faces) <= target_faces:
        return mesh
    try:
        import pyvista as pv

        pv_mesh = pv.PolyData(
            np.asarray(mesh.vertices),
            np.hstack([np.full((len(mesh.faces), 1), 3), mesh.faces]),
        )
        ratio = 1.0 - target_faces / len(mesh.faces)
        out = pv_mesh.decimate(ratio)
        faces = out.faces.reshape(-1, 4)[:, 1:]
        simplified = trimesh.Trimesh(vertices=out.points, faces=faces)
        if len(simplified.faces) > 0:
            return simplified
    except Exception:  # noqa: BLE001
        pass
    try:
        import fast_simplification

        vertices, faces = fast_simplification.simplify(
            mesh.vertices, mesh.faces, target_count=target_faces
        )
        simplified = trimesh.Trimesh(vertices=vertices, faces=faces)
        if len(simplified.faces) > 0:
            return simplified
    except Exception:  # noqa: BLE001
        pass
    return mesh


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    scale = read_json(job / "scale.json")
    obj_path = Path(scale["scaled_obj"])
    if not obj_path.exists():
        fail("coacd", f"scaled obj not found: {obj_path}")

    start = time.monotonic()
    mesh = trimesh.load(obj_path)
    if len(mesh.faces) == 0:
        fail("coacd", "scaled mesh has no faces")

    # Source volume uses the FULL scaled mesh (watertight when exported by Blender).
    if mesh.is_watertight and mesh.volume > 0:
        source_volume = float(mesh.volume)
        volume_method = "watertight_mesh"
    else:
        try:
            diag = float(np.linalg.norm(mesh.extents)) if len(mesh.extents) == 3 else 1.0
            pitch = max(diag / 128.0, 1e-6)
            source_volume = float(mesh.voxelized(pitch=pitch).volume)
            volume_method = "voxel_estimate"
        except Exception:  # noqa: BLE001
            source_volume = None
            volume_method = "unavailable"
    mesh_watertight = bool(mesh.is_watertight)

    coacd_cfg = cfg.get("coacd", {})
    target_faces = int(coacd_cfg.get("target_faces", 40000))
    mesh = decimate(mesh, target_faces)
    if len(mesh.faces) > target_faces:
        mesh = decimate(mesh, target_faces // 2)

    cm = coacd.Mesh(mesh.vertices, mesh.faces)
    parts = coacd.run_coacd(
        cm,
        threshold=coacd_cfg.get("threshold", 0.08),
        max_convex_hull=coacd_cfg.get("max_convex_hull", -1),
        preprocess_mode=coacd_cfg.get("preprocess_mode", "auto"),
        preprocess_resolution=coacd_cfg.get("preprocess_resolution", 30),
        resolution=coacd_cfg.get("resolution", 500),
        mcts_nodes=coacd_cfg.get("mcts_nodes", 20),
        mcts_iterations=coacd_cfg.get("mcts_iterations", 50),
        mcts_max_depth=coacd_cfg.get("mcts_max_depth", 3),
        pca=bool(coacd_cfg.get("pca", False)),
        merge=bool(coacd_cfg.get("merge", True)),
        decimate=bool(coacd_cfg.get("decimate", False)),
        max_ch_vertex=int(coacd_cfg.get("max_ch_vertex", 128)),
        extrude=bool(coacd_cfg.get("extrude", False)),
        extrude_margin=float(coacd_cfg.get("extrude_margin", 0.01)),
        apx_mode=str(coacd_cfg.get("apx_mode", "ch")),
        seed=int(coacd_cfg.get("seed", 0)),
        real_metric=bool(coacd_cfg.get("real_metric", False)),
    )
    # Retry once with a coarser decomposition if we blew the hull budget
    if not parts or len(parts) > MAX_HULLS:
        mesh = decimate(mesh, target_faces // 4)
        cm = coacd.Mesh(mesh.vertices, mesh.faces)
        parts = coacd.run_coacd(
            cm,
            threshold=0.1,
            max_convex_hull=-1,
            preprocess_mode=coacd_cfg.get("preprocess_mode", "auto"),
            preprocess_resolution=coacd_cfg.get("preprocess_resolution", 30),
            resolution=400,
            mcts_nodes=20,
            mcts_iterations=40,
            mcts_max_depth=3,
            pca=False,
            merge=True,
            decimate=False,
            max_ch_vertex=128,
            extrude=False,
            extrude_margin=float(coacd_cfg.get("extrude_margin", 0.01)),
            apx_mode="ch",
            seed=int(coacd_cfg.get("seed", 0)),
            real_metric=False,
        )
    if not parts:
        fail("coacd", "CoACD returned no convex hulls")
    if len(parts) > MAX_HULLS:
        fail("coacd", f"CoACD produced {len(parts)} hulls, exceeding limit {MAX_HULLS}")

    collision_dir = job / "collision"
    collision_dir.mkdir(parents=True, exist_ok=True)
    hull_meshes: list[trimesh.Trimesh] = []
    hull_records = []
    total_triangles = 0
    union_volume = 0.0
    for i, (v, f) in enumerate(parts):
        hull = trimesh.Trimesh(vertices=v, faces=f)
        # keep only the convex shell
        try:
            hull = trimesh.convex.convex_hull(hull)
        except Exception:  # noqa: BLE001
            pass
        hull.merge_vertices()
        hull.fix_normals()
        vol = hull_volume(np.asarray(hull.vertices))
        union_volume += vol
        total_triangles += len(hull.faces)
        path = collision_dir / f"hull_{i:03d}.obj"
        hull.export(path)
        hull_meshes.append(hull)
        hull_records.append({
            "id": f"hull_{i:03d}",
            "obj": f"collision/hull_{i:03d}.obj",
            "vertices": int(len(hull.vertices)),
            "faces": int(len(hull.faces)),
            "volume_m3": round(vol, 10),
            "center": [round(float(c), 6) for c in hull.center_mass],
            "extents": [round(float(e), 6) for e in hull.extents],
        })

    # Compound collision GLB
    compound = trimesh.Scene()
    for i, hull in enumerate(hull_meshes):
        compound.add_geometry(hull, node_name=f"hull_{i:03d}")
    compound_path = collision_dir / "collision_compound.glb"
    compound.export(compound_path)

    expansion = (union_volume / source_volume - 1.0) if source_volume and source_volume > 0 else None

    succeed(
        "coacd",
        {
            "collision_hulls": hull_records,
            "collision_compound_glb": str(compound_path.relative_to(job)).replace("\\", "/"),
            "total_hulls": len(hull_records),
            "total_triangles": total_triangles,
            "source_volume_m3": round(source_volume, 10) if source_volume else None,
            "source_volume_method": volume_method,
            "mesh_watertight": mesh_watertight,
            "coacd_union_volume_m3": round(union_volume, 10),
            "volume_expansion_ratio": round(expansion, 4) if expansion is not None else None,
            "union_method": "coacd_sum",
            "parameters": {
                "threshold": cfg.get("coacd", {}).get("threshold", 0.05),
                "max_convex_hull": cfg.get("coacd", {}).get("max_convex_hull", -1),
                "resolution": cfg.get("coacd", {}).get("resolution", 2000),
            },
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
