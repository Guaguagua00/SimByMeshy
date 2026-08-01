# SimByMeshy

> **Local research demo:** this server is not hardened for untrusted or public
> deployment. It has no user authentication, rate limiting, tenant isolation, or
> provider-spend controls. Run it only on a trusted local network unless you add
> those controls first.

An open-source demo pipeline that turns a text description into a simulation-ready rigid asset: a prompt → Meshy native multi-view image generation → Meshy Multi-Image-to-3D → texture-preserving GLB baking (pygltflib) → GPU multi-view render (moderngl/OpenGL) → ModelScope Qwen3-VL scale & material inference → CoACD convex decomposition → MJCF / OpenUSD export → MuJoCo & USD validation. A local Three.js inspector shows the real model, the collision decomposition, and a deterministic one-metre drop preview.

## Demo

### Generated model and physical properties

The local viewer presents the generated visual asset alongside validation status,
mass and dimensions, collision geometry, contact properties, dynamics, and the
estimated material composition.

![Generated teddy-bear model with simulation-ready property information](./docs/assets/page1.jpg)

### Interactive drop test

In Drop Test mode, drag the object in the viewport to choose a direction and
strength, then release to apply an off-centre impulse. The preview uses the
generated convex collision hulls and supports camera controls and slow motion.

<video src="./docs/assets/video1.mp4" controls width="100%"></video>

If the embedded player is unavailable, [watch the Drop Test interaction video](./docs/assets/video1.mp4).

## Features

- Deterministic multi-view prompt constraints; the original user prompt is preserved.
- Automatic live pipeline with no human approval gates (low confidence uses category priors or fails explicitly).
- Real multi-view render + Qwen3-VL joint scale/material estimation with structured JSON output.
- Native Meshy Multi-Image-to-3D remesh targeting 20,000 triangles for predictable downstream cost.
- Mass derived from the explicitly labeled CoACD hull-volume sum and material-library density; open visual meshes use a convex-hull inertia fallback.
- Three viewer modes: visual model, collision decomposition, drop test — all using the **real generated asset**, not a mock.
- Inspectable mass, dimensions, geometry, contact, dynamics, materials and validation data with provenance.
- MJCF and OpenUSD packages validated by reloading in MuJoCo and USD.

## Requirements

- **Node.js 20+** and npm 10+
- Python 3.10; exact tested package versions are pinned in `requirements.txt`
- An **OpenGL 3.3+ GPU** for multi-view rendering (moderngl; NVIDIA/AMD/Intel all work — no CUDA toolkit required)

```bash
conda create -n meshy python=3.10 -y
conda activate meshy
python -m pip install -r requirements.txt
```

## Quick start

```bash
cp .env.example .env
npm install
npm run dev
```

On PowerShell, use `Copy-Item .env.example .env` instead of `cp` if the `cp`
alias is unavailable.

Open `http://localhost:5173`. The API runs at `http://localhost:8787`.

### `.env`

Fill in `MODELSCOPE_API_KEY` and `MESHY_API_KEY` (create them at modelscope.cn and meshy.ai), then set `PYTHON_BIN` to the absolute path of your conda env's `python.exe`.

`PIPELINE_MODE=live` runs the full real pipeline. `PIPELINE_MODE=demo` returns a deterministic offline asset for development without credentials.

## Architecture

- `apps/api` — Express + TypeScript job orchestrator. Spawns the Python stage workers, resolves the VLM material to the material library, assembles the `AssetSpec`, and serves artifacts.
- `scripts/pipeline` — Python stage workers (`meshy_multiview`, `meshy`, `normalize`, `render`, `infer`, `scale`, `coacd`, `physics`, `export`, `validate`; legacy `zimage` remains available). Secrets come from environment variables, never from job JSON.
- `apps/web` — React/Vite/Three.js inspector; loads the real GLB + convex hulls via the viewer-manifest endpoint.
- `artifacts/<job_id>` — per-job stage outputs and exports, ignored by Git.

See [docs/architecture.md](./docs/architecture.md).

## Development checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
python -m pytest
```

`npm run lint` checks TypeScript/React with ESLint and Python with Ruff.

## API

| Method | Path                                                 | Purpose                                               |
| ------ | ---------------------------------------------------- | ----------------------------------------------------- |
| `POST` | `/api/v1/jobs`                                       | create a SimByMeshy task                              |
| `GET`  | `/api/v1/jobs/:id`                                   | status, stages, progress, warnings                    |
| `GET`  | `/api/v1/jobs/:id/events`                            | SSE progress                                          |
| `POST` | `/api/v1/jobs/:id/cancel`                            | cancel                                                |
| `GET`  | `/api/v1/jobs/:id/viewer-manifest`                   | GLB URLs + hull mesh data + physics for the 3D viewer |
| `GET`  | `/api/v1/jobs/:id/files/*`                           | generated artifacts (GLB, OBJ, textures)              |
| `GET`  | `/api/v1/jobs/:id/exports/download?format=mjcf\|usd` | export packages                                       |

## Security

Never commit `.env`, generated assets, or files under `api_key/`. Live jobs call
third-party services and can incur charges. Do not expose the API publicly: job
creation and key-configuration routes are intended for trusted local use. See
[SECURITY.md](./SECURITY.md).

## Third-party services and costs

Live mode uses Meshy and ModelScope APIs. Accounts, availability, rate limits,
pricing, generated-content rights, and provider terms are controlled by those
providers and are not included in the Apache-2.0 license for this repository.
Multi-view image generation and 3D reconstruction may consume paid Meshy credits;
check the provider dashboards before running live jobs. Demo mode is offline and
does not call either provider.

## License

Project source code is licensed under Apache-2.0. Generated models and derived
exports under `examples/` are attributed to Meshy and distributed under CC BY
4.0; see [examples/ASSET_LICENSES.md](./examples/ASSET_LICENSES.md).
