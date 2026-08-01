# Implementation architecture

The repository is an npm workspace (Express/TypeScript API + React/Vite/Three.js web app) that orchestrates a set of Python stage workers.

## Layout

- `apps/api`: job state machine, deterministic prompt composition, material database, `AssetSpec` assembly, viewer-manifest + artifact serving.
- `scripts/pipeline`: one Python worker per pipeline stage, invoked as `python -m pipeline.<stage> <job_dir>`.
- `scripts/pipeline/glb_ops.py`: texture-preserving GLB baking via pygltflib — only the POSITION/NORMAL accessors are rewritten, leaving UVs, materials and texture images byte-identical (the GLB analogue of EmbodiedGen's `_bake_obj_vertices`).
- `scripts/pipeline/gl_render.py`: GPU multi-view renderer built on moderngl (OpenGL 3.3, headless). No Blender, no CUDA toolkit, no torch.
- `apps/web`: local inspector and Rapier-powered collision preview using the real generated asset.
- `artifacts/<job_id>`: stage outputs, exports and validation reports.

## Live pipeline stages

1. `zimage` — ModelScope Z-Image text-to-image (async task protocol, base64/URL image out).
2. `meshy` — Meshy Image-to-3D (PBR on, `latest` model), polling until SUCCEEDED, then archives GLB/OBJ/textures before signed URLs expire.
3. `normalize` — pygltflib GLB baking: glTF (Y-up) → Z-up, grounded, horizontally centered by rewriting the POSITION/NORMAL accessors (textures preserved exactly); exports a geometry-only processing OBJ and a trimesh report.
4. `render` — moderngl GPU rasterizer: 8 fixed camera views (textured, Blinn-Phong) + a contact sheet for the VLM. No Blender.
5. `infer` — Qwen3-VL: estimates real dimensions (point + bounds + confidence) and picks `canonical_material_id`s from the server-provided list. Output is JSON-schema validated; low confidence falls back to category priors.
6. `scale` — uniform scale factor from median axis ratio; warns when axes disagree (no non-uniform stretching); bakes the scale into the GLB via pygltflib and exports a scaled processing OBJ.
7. `coacd` — decimates the processing mesh with VTK quadric decimation (pyvista; cleaner than fast-simplification at aggressive ratios, which fragment CoACD into dozens of hulls), runs CoACD convex decomposition (preprocess_resolution 30), writes hull OBJs + compound GLB + hull-union volume.
8. `physics` — mass = hull-union volume × density (density resolved from the TS material library); COM/inertia from scaled-mesh mass properties.
9. `export` — writes MJCF (free joint, textured visual OBJ via `export_textured_obj`, hull geoms, inertial, friction) and OpenUSD (metersPerUnit=1, Z-up, UsdPhysicsRigidBodyAPI/MassAPI, per-hull collision API, physics material).
10. `validate` — MuJoCo load + 2 s smoke drop (no NaN), USD stage open + physics prims, geometry/hull sanity.

## Key contracts

- **Coordinate convention**: meters, right-handed Z-up; object front faces -Y; origin at horizontal bbox centre projected to the lowest point; a 4×4 transform is recorded from source to canonical.
- **Secrets**: API keys live only in the server environment (`.env`); they are passed to workers via process env, never written to job JSON or logs.
- **AssetSpec**: a stable versioned contract both exporters consume; provenance/confidence/range accompany every inferred value. Estimated values are never shown as measurements.
- **Mass basis**: CoACD hull-union volume (robust to open Meshy meshes); COM/inertia from the scaled processing mesh with a convex-hull fallback.

## Demo mode

`PIPELINE_MODE=demo` returns a deterministic ceramic-mug-shaped `AssetSpec` for offline development and tests; it requires no external credentials. Live mode is fail-closed until ModelScope, Meshy, Blender and the Python env are configured.
