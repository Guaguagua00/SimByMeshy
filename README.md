# Text-to-SimReady

An open-source demo pipeline that turns a text description into a simulation-ready rigid asset: a prompt → Meshy (Image-to-3D, or directly via text-to-3d) → texture-preserving GLB baking (pygltflib) → GPU multi-view render (moderngl/OpenGL) → ModelScope Qwen3-VL scale & material inference → CoACD convex decomposition → MJCF / OpenUSD export → MuJoCo & USD validation. A local Three.js inspector shows the real model, the collision decomposition, and a deterministic one-metre drop preview.

## Features

- Deterministic prompt append; the original user prompt is never rewritten.
- Automatic live pipeline with no human approval gates (low confidence uses category priors or fails explicitly).
- Real multi-view render + Qwen3-VL joint scale/material estimation with structured JSON output.
- Mass derived from the CoACD hull-union volume and material-library density; COM and inertia from the scaled mesh.
- Three viewer modes: visual model, collision decomposition, drop test — all using the **real generated asset**, not a mock.
- Inspectable mass, dimensions, geometry, contact, dynamics, materials and validation data with provenance.
- MJCF and OpenUSD packages validated by reloading in MuJoCo and USD.

## Requirements

- **Node.js 20+** and npm 10+
- A Python 3.10 environment with: `coacd trimesh fast-simplification pyvista moderngl numpy scipy pillow requests mujoco usd-core pygltflib`
- An **OpenGL 3.3+ GPU** for multi-view rendering (moderngl; NVIDIA/AMD/Intel all work — no CUDA toolkit required)

```bash
conda create -n meshy python=3.10 -y
conda activate meshy
pip install coacd trimesh fast-simplification pyvista moderngl numpy scipy pillow requests mujoco usd-core pygltflib
```

## Quick start

```bash
cp .env.example .env
npm install
npm run dev
```

Open `http://localhost:5173`. The API runs at `http://localhost:8787`.

### `.env`

Fill in `MODELSCOPE_API_KEY` and `MESHY_API_KEY` (create them at modelscope.cn and meshy.ai), then set `PYTHON_BIN` to the absolute path of your conda env's `python.exe`.

`PIPELINE_MODE=live` runs the full real pipeline. `PIPELINE_MODE=demo` returns a deterministic offline asset for development without credentials.

## Architecture

- `apps/api` — Express + TypeScript job orchestrator. Spawns the Python stage workers, resolves the VLM material to the material library, assembles the `AssetSpec`, and serves artifacts.
- `scripts/pipeline` — Python stage workers (`zimage`, `meshy`, `normalize`, `render`, `infer`, `scale`, `coacd`, `physics`, `export`, `validate`). Secrets come from environment variables, never from job JSON.
- `scripts/blender` — Blender headless scripts (normalize, multi-view render, uniform scale).
- `apps/web` — React/Vite/Three.js inspector; loads the real GLB + convex hulls via the viewer-manifest endpoint.
- `artifacts/<job_id>` — per-job stage outputs and exports, ignored by Git.

See [docs/architecture.md](./docs/architecture.md) and [SIM_READY_DEMO_ARCHITECTURE.md](./SIM_READY_DEMO_ARCHITECTURE.md).

## API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/v1/jobs` | create a text-to-SimReady task |
| `GET` | `/api/v1/jobs/:id` | status, stages, progress, warnings |
| `GET` | `/api/v1/jobs/:id/events` | SSE progress |
| `POST` | `/api/v1/jobs/:id/cancel` | cancel |
| `GET` | `/api/v1/jobs/:id/viewer-manifest` | GLB URLs + hull mesh data + physics for the 3D viewer |
| `GET` | `/api/v1/jobs/:id/files/*` | generated artifacts (GLB, OBJ, textures) |
| `GET` | `/api/v1/jobs/:id/exports/download?format=mjcf\|usd` | export packages |

## Security

Never commit `.env`, generated assets, or files under `api_key/`. See [SECURITY.md](./SECURITY.md).

## License

Apache-2.0.
