"""Reusable cleanup and volumetric mass-proxy helpers for generated meshes."""
from __future__ import annotations

import math

import numpy as np
import trimesh


def clean_generated_mesh(
    mesh: trimesh.Trimesh,
    *,
    min_area_fraction: float = 1e-4,
    min_largest_area_fraction: float = 1e-3,
) -> tuple[trimesh.Trimesh, list[trimesh.Trimesh], dict]:
    """Clean topology and discard components too small to affect simulation.

    The thresholds are deliberately relative to surface area so the operation
    is scale independent. Voxel mass properties later provide the robust
    self-intersection/closure treatment; this function preserves surface detail
    needed by CoACD.
    """
    work = mesh.copy()
    input_faces = int(len(work.faces))
    input_vertices = int(len(work.vertices))
    if input_faces == 0:
        raise ValueError("mesh has no faces")

    finite_vertices = np.isfinite(work.vertices).all(axis=1)
    finite_faces = finite_vertices[work.faces].all(axis=1)
    work.update_faces(finite_faces)
    work.remove_unreferenced_vertices()

    before_degenerate = len(work.faces)
    work.update_faces(work.nondegenerate_faces())
    removed_degenerate = before_degenerate - len(work.faces)
    before_duplicate = len(work.faces)
    work.update_faces(work.unique_faces())
    removed_duplicate = before_duplicate - len(work.faces)
    work.remove_unreferenced_vertices()

    diagonal = max(float(np.linalg.norm(work.extents)), 1e-9)
    merge_tolerance = diagonal * 1e-6
    merge_digits = max(0, int(math.ceil(-math.log10(merge_tolerance))))
    vertices_before_merge = len(work.vertices)
    work.merge_vertices(digits_vertex=merge_digits)
    merged_vertices = vertices_before_merge - len(work.vertices)
    work.remove_unreferenced_vertices()
    trimesh.repair.fix_winding(work)
    trimesh.repair.fix_normals(work, multibody=True)
    trimesh.repair.fix_inversion(work, multibody=True)

    raw_components = list(work.split(only_watertight=False))
    areas = np.asarray([float(component.area) for component in raw_components])
    total_area = float(areas.sum())
    largest_area = float(areas.max()) if len(areas) else 0.0
    minimum_area = max(
        total_area * min_area_fraction,
        largest_area * min_largest_area_fraction,
    )
    kept = [
        component
        for component in raw_components
        if len(component.faces) >= 4 and float(component.area) >= minimum_area
    ]
    if not kept and raw_components:
        kept = [raw_components[int(np.argmax(areas))]]

    repaired_components = 0
    for component in kept:
        was_watertight = bool(component.is_watertight)
        trimesh.repair.fill_holes(component)
        trimesh.repair.fix_normals(component)
        if not was_watertight and component.is_watertight:
            repaired_components += 1

    if not kept:
        raise ValueError("cleanup removed every mesh component")
    kept.sort(key=lambda component: float(component.area), reverse=True)
    cleaned = trimesh.util.concatenate(kept)
    cleaned.remove_unreferenced_vertices()

    return cleaned, kept, {
        "input_faces": input_faces,
        "input_vertices": input_vertices,
        "output_faces": int(len(cleaned.faces)),
        "output_vertices": int(len(cleaned.vertices)),
        "input_components": len(raw_components),
        "kept_components": len(kept),
        "removed_components": len(raw_components) - len(kept),
        "removed_degenerate_faces": int(removed_degenerate),
        "removed_duplicate_faces": int(removed_duplicate),
        "merged_vertices": int(merged_vertices),
        "hole_repaired_components": repaired_components,
        "watertight_components": sum(bool(component.is_watertight) for component in kept),
        "minimum_component_area_m2": minimum_area,
        "merge_tolerance_m": merge_tolerance,
        "self_intersection_handling": "voxel_mass_proxy",
    }


def voxel_mass_properties(
    mesh: trimesh.Trimesh,
    density: float,
    *,
    resolution: int = 128,
) -> tuple[np.ndarray, np.ndarray, float, float, float]:
    """Compute solid mass properties from filled voxel cells.

    Returns COM, inertia about COM, mass, occupied volume, and voxel pitch.
    Treating cells as cubes makes the result independent from CoACD overlap and
    robust to open or self-intersecting triangle surfaces.
    """
    longest_extent = max(float(np.max(mesh.extents)), 1e-9)
    pitch = max(longest_extent / resolution, 1e-6)
    voxels = mesh.voxelized(pitch=pitch).fill()
    centers = np.asarray(voxels.points, dtype=float)
    if len(centers) == 0:
        raise ValueError("voxel mass proxy is empty")

    cell_volume = pitch**3
    cell_mass = density * cell_volume
    mass = cell_mass * len(centers)
    volume = cell_volume * len(centers)
    com = centers.mean(axis=0)
    offsets = centers - com
    squared = offsets**2
    inertia = np.zeros((3, 3), dtype=float)
    inertia[0, 0] = cell_mass * np.sum(squared[:, 1] + squared[:, 2])
    inertia[1, 1] = cell_mass * np.sum(squared[:, 0] + squared[:, 2])
    inertia[2, 2] = cell_mass * np.sum(squared[:, 0] + squared[:, 1])
    inertia[0, 1] = inertia[1, 0] = -cell_mass * np.sum(offsets[:, 0] * offsets[:, 1])
    inertia[0, 2] = inertia[2, 0] = -cell_mass * np.sum(offsets[:, 0] * offsets[:, 2])
    inertia[1, 2] = inertia[2, 1] = -cell_mass * np.sum(offsets[:, 1] * offsets[:, 2])
    # Add each cube's inertia about its own center.
    inertia += np.eye(3) * (cell_mass * len(centers) * pitch**2 / 6.0)
    return com, inertia, float(mass), float(volume), float(pitch)
