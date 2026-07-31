"""Stage: compute mass, centre of mass and inertia from the scaled mesh + density.

Mass uses the CoACD hull-union volume (robust to open meshes). COM and inertia
come from the scaled processing mesh's mass properties, with a convex-hull
fallback when the mesh is not watertight. Inertia is rescaled so it is consistent
with the union-volume mass basis.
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
    stage_config,
    succeed,
)


def mass_properties_of(mesh: trimesh.Trimesh, density: float):
    """Return (center_mass, inertia_tensor) for a mesh at given density."""
    mesh.density = density
    mp = mesh.mass_properties
    com = np.asarray(mp.center_mass, dtype=float)
    inertia = np.asarray(mp.inertia, dtype=float)  # about COM, density-scaled
    return com, inertia, float(mp.mass), float(mp.volume)


def main() -> None:
    job = job_dir()
    cfg = stage_config(job)
    coacd = read_json(job / "coacd.json")
    scale = read_json(job / "scale.json")

    density = cfg.get("density_kg_m3")
    if not density or density <= 0:
        fail("physics", "density_kg_m3 not provided in stage config")

    start = time.monotonic()
    volume = coacd["coacd_union_volume_m3"]
    mass = volume * density

    obj_path = Path(scale["scaled_obj"])
    mesh = trimesh.load(obj_path)
    if len(mesh.faces) == 0:
        fail("physics", "scaled mesh has no faces")

    # COM and inertia
    inertia_source = "processing_mesh"
    try:
        com, inertia, mp_mass, mesh_volume = mass_properties_of(mesh, density)
        if not np.isfinite(inertia).all() or mesh_volume <= 0:
            raise ValueError("bad mass properties")
        # Rescale inertia to the union-volume mass basis
        inertia = inertia * (mass / mp_mass)
    except Exception:  # noqa: BLE001
        hull = trimesh.convex.convex_hull(mesh)
        com, inertia, mp_mass, _ = mass_properties_of(hull, density)
        inertia = inertia * (mass / mp_mass)
        inertia_source = "convex_hull_approx"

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
            "method": "coacd_union_volume * density; mass_properties for COM/inertia",
            "duration_s": round(time.monotonic() - start, 2),
        },
    )


if __name__ == "__main__":
    main()
