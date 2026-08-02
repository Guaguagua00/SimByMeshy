from pathlib import Path

import numpy as np
import pytest
import trimesh

from scripts.pipeline.coacd import (
    estimate_source_volume,
)
from scripts.pipeline.geometry_cleanup import (
    clean_generated_mesh,
    voxel_mass_properties,
)
from scripts.pipeline.glb_ops import yup_to_zup
from scripts.pipeline.normalize import trimesh_report
from scripts.pipeline.physics import mass_properties_of, shell_mass_properties


def test_yup_to_zup_maps_positive_y_to_positive_z() -> None:
    transformed = yup_to_zup() @ np.array([0.0, 1.0, 0.0])
    np.testing.assert_allclose(transformed, [0.0, 0.0, 1.0], atol=1e-12)


def test_surface_area_scales_by_length_squared(tmp_path: Path) -> None:
    mesh = trimesh.creation.box(extents=[1.0, 2.0, 3.0])
    original_area = mesh.area
    mesh.apply_scale(0.25)
    path = tmp_path / "scaled.obj"
    mesh.export(path)

    report = trimesh_report(path)

    assert report["surface_area_units2"] == pytest.approx(original_area * 0.25**2)


def test_open_mesh_uses_filled_voxel_volume() -> None:
    mesh = trimesh.creation.box(extents=[1.0, 1.0, 1.0])
    mesh.update_faces(np.arange(len(mesh.faces) - 2))
    assert not mesh.is_watertight

    volume, method = estimate_source_volume(mesh, voxel_resolution=48)

    assert method == "filled_voxel_estimate"
    assert volume is not None
    assert 0.75 < volume < 1.25


def test_open_mesh_volume_has_scipy_fill_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    mesh = trimesh.creation.box(extents=[1.0, 1.0, 1.0])
    mesh.update_faces(np.arange(len(mesh.faces) - 2))

    def unavailable_fill(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("morphology backend unavailable")

    monkeypatch.setattr(trimesh.voxel.VoxelGrid, "fill", unavailable_fill)
    volume, method = estimate_source_volume(mesh, voxel_resolution=48)

    assert method == "filled_voxel_estimate"
    assert volume is not None
    assert 0.75 < volume < 1.25


def test_box_mass_properties_are_finite_and_positive() -> None:
    mesh = trimesh.creation.box(extents=[0.2, 0.3, 0.4])
    center, inertia, mass, volume = mass_properties_of(mesh, density=500.0)

    np.testing.assert_allclose(center, [0.0, 0.0, 0.0], atol=1e-12)
    assert mass == pytest.approx(12.0)
    assert volume == pytest.approx(0.024)
    assert np.isfinite(inertia).all()
    assert np.linalg.eigvalsh(inertia).min() > 0


def test_cleanup_removes_tiny_disconnected_component() -> None:
    main = trimesh.creation.box(extents=[1.0, 1.0, 1.0])
    speck = trimesh.creation.icosphere(radius=0.001)
    speck.apply_translation([2.0, 0.0, 0.0])
    combined = trimesh.util.concatenate([main, speck])

    cleaned, components, report = clean_generated_mesh(combined)

    assert len(components) == 1
    assert report["removed_components"] == 1
    assert cleaned.extents.max() == pytest.approx(1.0)


def test_voxel_mass_properties_do_not_depend_on_collision_hulls() -> None:
    mesh = trimesh.creation.box(extents=[1.0, 1.0, 1.0])
    com, inertia, mass, volume, _ = voxel_mass_properties(mesh, 500.0, resolution=48)

    np.testing.assert_allclose(com, [0.0, 0.0, 0.0], atol=0.05)
    assert 450.0 < mass < 550.0
    assert 0.9 < volume < 1.1
    assert np.linalg.eigvalsh(inertia).min() > 0


def test_shell_mass_uses_area_and_thickness() -> None:
    mesh = trimesh.creation.box(extents=[1.0, 1.0, 1.0])
    _, inertia, mass, volume = shell_mass_properties(mesh, density=1000.0, thickness=0.01)

    assert volume == pytest.approx(0.06)
    assert mass == pytest.approx(60.0)
    assert np.linalg.eigvalsh(inertia).min() > 0
