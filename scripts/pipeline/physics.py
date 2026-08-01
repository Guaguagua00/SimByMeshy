"""Compute mass properties independently from collision decomposition."""
from __future__ import annotations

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
from .geometry_cleanup import clean_generated_mesh, voxel_mass_properties


def mass_properties_of(mesh: trimesh.Trimesh, density: float):
    """Return (center_mass, inertia_tensor) for a mesh at given density."""
    mesh.density = density
    mp = mesh.mass_properties
    com = np.asarray(mp.center_mass, dtype=float)
    inertia = np.asarray(mp.inertia, dtype=float)  # about COM, density-scaled
    return com, inertia, float(mp.mass), float(mp.volume)


def shell_mass_properties(mesh: trimesh.Trimesh, density: float, thickness: float):
    """Approximate a thin shell with area-weighted triangle centroid masses."""
    areas = np.asarray(mesh.area_faces, dtype=float)
    centers = np.asarray(mesh.triangles_center, dtype=float)
    valid = np.isfinite(areas) & (areas > 0) & np.isfinite(centers).all(axis=1)
    areas = areas[valid]
    centers = centers[valid]
    if not len(areas):
        raise ValueError("shell mesh has no valid triangle area")
    face_masses = areas * thickness * density
    mass = float(face_masses.sum())
    volume = float(areas.sum() * thickness)
    com = np.average(centers, axis=0, weights=face_masses)
    offsets = centers - com
    inertia = np.zeros((3, 3), dtype=float)
    inertia[0, 0] = np.sum(face_masses * (offsets[:, 1] ** 2 + offsets[:, 2] ** 2))
    inertia[1, 1] = np.sum(face_masses * (offsets[:, 0] ** 2 + offsets[:, 2] ** 2))
    inertia[2, 2] = np.sum(face_masses * (offsets[:, 0] ** 2 + offsets[:, 1] ** 2))
    inertia[0, 1] = inertia[1, 0] = -np.sum(face_masses * offsets[:, 0] * offsets[:, 1])
    inertia[0, 2] = inertia[2, 0] = -np.sum(face_masses * offsets[:, 0] * offsets[:, 2])
    inertia[1, 2] = inertia[2, 1] = -np.sum(face_masses * offsets[:, 1] * offsets[:, 2])
    return com, inertia, mass, volume


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    coacd = read_json(job / "coacd.json")
    scale = read_json(job / "scale.json")
    infer = read_json(job / "infer.json")

    density = cfg.get("density_kg_m3")
    if not density or density <= 0:
        fail("physics", "density_kg_m3 not provided in stage config")

    start = time.monotonic()
    physical_proxy_obj = coacd.get("physical_proxy_obj")
    cleaned_obj = coacd.get("cleaned_processing_obj")
    obj_path = (
        job / physical_proxy_obj
        if physical_proxy_obj
        else job / cleaned_obj
        if cleaned_obj
        else Path(scale["scaled_obj"])
    )
    mesh = trimesh.load(obj_path)
    if len(mesh.faces) == 0:
        fail("physics", "scaled mesh has no faces")

    if not physical_proxy_obj and not cleaned_obj:
        mesh, _, _ = clean_generated_mesh(mesh)

    materials = infer.get("materials", [])
    shell_materials = [m for m in materials if m.get("construction") == "shell"]
    shell_fraction = sum(float(m.get("fraction", 0.0)) for m in shell_materials)
    try:
        if shell_fraction >= 0.5:
            weighted_thickness = sum(
                float(m.get("fraction", 0.0)) * float(m.get("estimated_thickness_m") or 0.0)
                for m in shell_materials
            ) / shell_fraction
            if weighted_thickness <= 0:
                raise ValueError("shell thickness unavailable")
            shell_mesh = trimesh.load(job / cleaned_obj) if cleaned_obj else mesh
            com, inertia, mass, volume = shell_mass_properties(
                shell_mesh, density, weighted_thickness
            )
            inertia_source = "cleaned_surface_shell"
            mass_method = "cleaned surface area * estimated shell thickness * density"
            mass_proxy_resolution = None
        elif mesh.is_watertight and mesh.volume > 0:
            com, inertia, mass, volume = mass_properties_of(mesh, density)
            inertia_source = (
                "watertight_physical_proxy"
                if physical_proxy_obj
                else "cleaned_watertight_mesh"
            )
            mass_method = (
                "watertight physical proxy volume * density"
                if physical_proxy_obj
                else "cleaned watertight mesh volume * density"
            )
            mass_proxy_resolution = None
        else:
            resolution = int(cfg.get("mass_voxel_resolution", 128))
            com, inertia, mass, volume, pitch = voxel_mass_properties(
                mesh, density, resolution=resolution
            )
            inertia_source = "filled_voxel_mass_proxy"
            mass_method = "cleaned filled voxel volume * density"
            mass_proxy_resolution = {"resolution": resolution, "pitch_m": pitch}
    except Exception as exc:  # noqa: BLE001
        fail("physics", f"independent mass-property computation failed: {exc}")

    eigenvalues, eigenvectors = np.linalg.eigh(inertia)
    order = np.argsort(eigenvalues)[::-1]
    principal = [float(eigenvalues[i]) for i in order]
    axes = [np.asarray(eigenvectors[:, i], dtype=float).tolist() for i in order]

    if any(p <= 0 for p in principal):
        fail("physics", f"non-positive principal inertia: {principal}")

    succeed(
        "physics",
        {
            "mass_kg": round(mass, 6),
            "effective_density_kg_m3": density,
            "volume_m3": round(volume, 10),
            "center_of_mass_m": [round(float(c), 6) for c in com],
            "principal_inertia_kg_m2": [round(p, 10) for p in principal],
            "inertia_tensor_kg_m2": [[round(float(v), 10) for v in row] for row in inertia],
            "principal_axes": axes,
            "inertia_source": inertia_source,
            "method": mass_method,
            "mass_proxy": mass_proxy_resolution,
            "collision_hull_volume_sum_m3": coacd["collision_hull_volume_sum_m3"],
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
