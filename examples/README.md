# Examples

Curated simulation-ready outputs used by the local viewer's **Examples** section.

## Asset license and attribution

The generated 3D assets in this directory are distributed under the Creative
Commons Attribution 4.0 International license (CC BY 4.0).

**Model created with Meshy — CC BY 4.0.**

The attribution applies to the generated models, collision geometry, and derived
USD/MJCF exports. The repository's Apache-2.0 license applies to project code and
does not replace the asset license. See [ASSET_LICENSES.md](./ASSET_LICENSES.md)
for the per-example record.

Each example contains only the files needed for viewing, collision inspection,
and export download:

- `scaled/model.glb`
- `collision/` convex hull meshes
- compact stage metadata and validation report
- `export/mjcf.zip` and `export/usd.zip`

Raw provider responses, signed URLs, intermediate renders, and duplicate meshes
are intentionally excluded.

## Export verification

All three curated examples were independently checked with the pinned Python
environment:

- ZIP integrity passed for MJCF and USD packages.
- `mujoco.MjModel.from_xml_path()` loaded each MJCF model.
- Each model completed a 600-step MuJoCo smoke simulation.
- `Usd.Stage.Open()` loaded each USD stage.
- A `UsdPhysics.RigidBodyAPI` prim was present in each stage.
- MJCF visual geometry is in group 0; collision geometry is in group 3 and is
  hidden by default while remaining physically active.
- USD render and collision geometry use separate `visuals` and `collisions`
  branches; collision prims are hidden guide geometry with active CollisionAPI.

The bear was revalidated under the current policy after the former
connected-component gate was removed. It passes all 11 current geometry,
simulation, settling, MJCF, and USD checks.
