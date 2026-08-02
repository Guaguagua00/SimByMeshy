"""Stage: CoACD convex decomposition of the scaled processing mesh.

Writes per-hull OBJ files, a compound collision GLB, a hull-volume-sum report,
and a collision overlay preview.
"""
from __future__ import annotations

import time
from pathlib import Path

import coacd
import numpy as np
import trimesh
from scipy import ndimage
from scipy.spatial import ConvexHull

from .common import (
    fail,
    job_dir,
    read_json,
    stage_config,
    succeed,
)


def hull_volume(v) -> float:
    if len(v) < 4:
        return 0.0
    return float(ConvexHull(v).volume)


def estimate_source_volume(
    mesh: trimesh.Trimesh, voxel_resolution: int = 128
) -> tuple[float | None, str]:
    """Measure closed meshes exactly and estimate open meshes with filled voxels."""
    if mesh.is_watertight and mesh.volume > 0:
        return float(mesh.volume), "watertight_mesh"
    try:
        voxel_source = mesh.copy()
        # Closing simple boundary loops before voxel filling prevents an open top
        # from being interpreted as an empty shell. The original visual mesh is
        # never modified or used directly for inertia.
        trimesh.repair.fill_holes(voxel_source)
        diag = (
            float(np.linalg.norm(voxel_source.extents))
            if len(voxel_source.extents) == 3
            else 1.0
        )
        pitch = max(diag / voxel_resolution, 1e-6)
        surface_voxels = voxel_source.voxelized(pitch=pitch)
        try:
            volume = float(surface_voxels.fill().volume)
        except Exception:  # noqa: BLE001
            # Trimesh delegates filling to an optional morphology backend whose
            # availability has varied across platforms. SciPy is a pinned runtime
            # dependency, so use the same closed-voxel semantics directly when
            # that backend is unavailable.
            filled = ndimage.binary_fill_holes(surface_voxels.matrix)
            volume = float(np.count_nonzero(filled) * pitch**3)
        return (volume, "filled_voxel_estimate") if volume > 0 else (None, "unavailable")
    except Exception as exc:  # noqa: BLE001
        # Do not silently hide platform-specific voxelization failures in CI or
        # production logs. The return contract remains non-throwing because a
        # missing source-volume estimate is reported by validation downstream.
        print(f"warning: filled voxel source-volume estimate failed: {exc}")
        return None, "unavailable"


def run_embodiedgen_style_coacd(mesh: trimesh.Trimesh, cfg: dict):
    """Run CoACD directly, retrying only with forced manifold preprocessing."""
    attempts = []
    last_error = None
    for preprocess_mode in dict.fromkeys([cfg.get("preprocess_mode", "auto"), "on"]):
        attempts.append(preprocess_mode)
        try:
            parts = coacd.run_coacd(
                coacd.Mesh(mesh.vertices, mesh.faces),
                threshold=cfg.get("threshold", 0.05),
                max_convex_hull=int(cfg.get("max_convex_hull", 64)),
                preprocess_mode=preprocess_mode,
                preprocess_resolution=int(cfg.get("preprocess_resolution", 30)),
                resolution=int(cfg.get("resolution", 2000)),
                mcts_nodes=int(cfg.get("mcts_nodes", 20)),
                mcts_iterations=int(cfg.get("mcts_iterations", 150)),
                mcts_max_depth=int(cfg.get("mcts_max_depth", 3)),
                pca=bool(cfg.get("pca", False)),
                merge=bool(cfg.get("merge", True)),
                decimate=False,
                max_ch_vertex=int(cfg.get("max_ch_vertex", 128)),
                extrude=False,
                extrude_margin=float(cfg.get("extrude_margin", 0.01)),
                apx_mode="ch",
                seed=int(cfg.get("seed", 0)),
                real_metric=bool(cfg.get("real_metric", False)),
            )
            if parts:
                return parts, attempts, preprocess_mode
            last_error = "CoACD returned no convex hulls"
        except Exception as exc:  # noqa: BLE001
            last_error = str(exc)
    raise RuntimeError(last_error or "CoACD failed")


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

    source_volume, volume_method = estimate_source_volume(mesh)
    mesh_watertight = bool(mesh.is_watertight)
    collision_dir = job / "collision"
    collision_dir.mkdir(parents=True, exist_ok=True)

    coacd_cfg = cfg.get("coacd", {})
    try:
        parts, preprocess_attempts, selected_preprocess_mode = (
            run_embodiedgen_style_coacd(mesh, coacd_cfg)
        )
    except Exception as exc:  # noqa: BLE001
        fail("coacd", f"CoACD failed after preprocess retry: {exc}")

    all_vertices = np.vstack([np.asarray(vertices) for vertices, _ in parts])
    collision_extents = np.ptp(all_vertices, axis=0)
    bbox_scale = np.divide(
        mesh.extents,
        collision_extents,
        out=np.ones(3, dtype=float),
        where=collision_extents > 1e-12,
    ) * float(coacd_cfg.get("collision_bbox_margin", 1.005))
    parts = [(np.asarray(vertices) * bbox_scale, faces) for vertices, faces in parts]

    hull_meshes: list[trimesh.Trimesh] = []
    hull_records = []
    total_triangles = 0
    hull_volume_sum = 0.0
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
        hull_volume_sum += vol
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

    expansion = (hull_volume_sum / source_volume - 1.0) if source_volume and source_volume > 0 else None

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
            "collision_hull_volume_sum_m3": round(hull_volume_sum, 10),
            "volume_expansion_ratio": round(expansion, 4) if expansion is not None else None,
            "collision_volume_method": "hull_volume_sum",
            "parameters": {
                "threshold": cfg.get("coacd", {}).get("threshold", 0.05),
                "max_convex_hull": cfg.get("coacd", {}).get("max_convex_hull", 64),
                "resolution": cfg.get("coacd", {}).get("resolution", 2000),
                "mcts_iterations": cfg.get("coacd", {}).get("mcts_iterations", 150),
                "preprocess_attempts": preprocess_attempts,
                "selected_preprocess_mode": selected_preprocess_mode,
                "collision_bbox_scale": bbox_scale.tolist(),
                "collision_bbox_margin": coacd_cfg.get("collision_bbox_margin", 1.005),
            },
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
