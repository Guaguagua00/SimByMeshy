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

1. `meshy_multiview` — Meshy native Text-to-Image with `generate_multi_view=true`; archives up to four source views and its task id.
2. `meshy` — passes the image task id directly to Meshy Multi-Image-to-3D (`latest`/Meshy 6, PBR on), enables triangle remeshing with a 20,000-face target, polls until SUCCEEDED, then archives GLB/OBJ/textures before signed URLs expire. Legacy Z-Image and direct Text-to-3D paths remain opt-in.
3. `normalize` — pygltflib GLB baking: glTF (Y-up) → Z-up, grounded, horizontally centered by rewriting the POSITION/NORMAL accessors (textures preserved exactly); exports a geometry-only processing OBJ and a trimesh report.
4. `render` — moderngl GPU rasterizer: 8 fixed camera views (textured, Blinn-Phong) + a contact sheet for the VLM. No Blender.
5. `infer` — Qwen3-VL: estimates real dimensions (point + bounds + confidence) and picks `canonical_material_id`s from the server-provided list. Output is JSON-schema validated; low confidence falls back to category priors.
6. `scale` — uniform scale factor from median axis ratio; warns when axes disagree (no non-uniform stretching); bakes the scale into the GLB via pygltflib and exports a scaled processing OBJ.
7. `coacd` — decimates the processing mesh with VTK quadric decimation (pyvista; cleaner than fast-simplification at aggressive ratios, which fragment CoACD into dozens of hulls), runs CoACD convex decomposition (preprocess_resolution 30), and writes hull OBJs + compound GLB + the explicitly labeled hull-volume sum.
8. `physics` — mass = collision hull-volume sum × density (density resolved from the TS material library); COM/inertia come from scaled-mesh mass properties only for watertight meshes, otherwise from a convex-hull fallback.
9. `export` — writes MJCF (free joint, textured visual OBJ via `export_textured_obj`, hull geoms, inertial, friction) and OpenUSD (metersPerUnit=1, Z-up, UsdPhysicsRigidBodyAPI/MassAPI, per-hull collision API, physics material).
10. `validate` — MuJoCo load + settling drop test, USD stage open + physics prims, geometry/hull sanity. Connected-component count remains report metadata and is not a validation gate.

## Key contracts

- **Coordinate convention**: meters, right-handed Z-up; object front faces -Y; origin at horizontal bbox centre projected to the lowest point; a 4×4 transform is recorded from source to canonical.
- **Secrets**: API keys live only in the server environment (`.env`); they are passed to workers via process env, never written to job JSON or logs.
- **AssetSpec**: a stable versioned contract both exporters consume; provenance/confidence/range accompany every inferred value. Estimated values are never shown as measurements.
- **Mass basis**: CoACD hull-volume sum (overlap is not removed); COM/inertia from a watertight scaled mesh or a convex-hull fallback.

## Demo mode

`PIPELINE_MODE=demo` returns a deterministic ceramic-mug-shaped `AssetSpec` for offline development and tests; it requires no external credentials. Live mode is fail-closed until ModelScope, Meshy, and the pinned Python environment are configured.
