# Examples

Curated simulation-ready outputs used by the local viewer's **Examples** section.

Each example contains only the files needed for viewing, collision inspection,
and export download:

- `scaled/model.glb`
- `collision/` convex hull meshes
- compact stage metadata and validation report
- `export/mjcf.zip` and `export/usd.zip`

Raw provider responses, signed URLs, intermediate renders, and duplicate meshes
are intentionally excluded.

## Export verification

Both `toy-car` and `toy-bear` were independently checked with the pinned Python
environment:

- ZIP integrity passed for MJCF and USD packages.
- `mujoco.MjModel.from_xml_path()` loaded each MJCF model.
- Each model completed a 600-step MuJoCo smoke simulation.
- `Usd.Stage.Open()` loaded each USD stage.
- A `UsdPhysics.RigidBodyAPI` prim was present in each stage.

The bear was revalidated under the current policy after the former
connected-component gate was removed. It passes all 11 current geometry,
simulation, settling, MJCF, and USD checks.
