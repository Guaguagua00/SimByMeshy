import dotenv from "dotenv";
import cors from "cors";
import express from "express";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { JobStore } from "./pipeline.js";
import { buildViewerManifest } from "./viewer-manifest.js";

// `npm run --workspace` runs with cwd=apps/api, so resolve .env from the repo root.
const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const ENV_FILE = path.resolve(REPO_ROOT, ".env");
dotenv.config({ path: ENV_FILE });

const app = express();
const jobs = new JobStore();
app.use(cors({ origin: process.env.WEB_ORIGIN ?? "http://localhost:5173" }));
app.use(express.json({ limit: "64kb" }));

const ARTIFACT_DIR = path.resolve(REPO_ROOT, process.env.ARTIFACT_DIR ?? "./artifacts");
const EXAMPLES_DIR = path.resolve(REPO_ROOT, "examples");

function dataDirForJob(job: { id: string; isExample?: boolean; exampleSlug?: string }): string {
  return job.isExample
    ? path.join(EXAMPLES_DIR, job.exampleSlug ?? job.id.replace(/^example:/, ""))
    : path.join(ARTIFACT_DIR, job.id);
}

function pipelineMode(): string {
  return process.env.PIPELINE_MODE ?? "live";
}

function keysConfigured(): { modelscope: boolean; meshy: boolean } {
  return {
    modelscope: Boolean(process.env.MODELSCOPE_API_KEY),
    meshy: Boolean(process.env.MESHY_API_KEY),
  };
}

/** Replace or append a KEY=value line in the .env file (never logs the value). */
async function upsertEnvKey(lines: string[], key: string, value: string): Promise<string[]> {
  const line = `${key}=${value}`;
  const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (idx >= 0) {
    lines[idx] = line;
  } else {
    lines.push(line);
  }
  return lines;
}

/**
 * Cheap live validation of a ModelScope key. `/v1/models` is public and does not
 * authenticate, so we hit the chat completions endpoint with a single token —
 * a bad key returns 401, a good one completes (costs a fraction of a cent).
 */
async function validateModelScopeKey(apiKey: string): Promise<boolean> {
  try {
    const resp = await fetch("https://api-inference.modelscope.cn/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "deepseek-ai/DeepSeek-V4-Flash",
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
      }),
      signal: AbortSignal.timeout(20000),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

app.get("/api/v1/health", (_req, res) =>
  res.json({ status: "ok", mode: pipelineMode(), keys: keysConfigured() }),
);

/* Whether both provider API keys are configured (never returns the values). */
app.get("/api/v1/settings/keys", (_req, res) =>
  res.json({ mode: pipelineMode(), ...keysConfigured() }),
);

/* Save provider API keys to the repo .env and apply them to this process.
   Keys are written server-side only; the browser never persists them. */
app.post("/api/v1/settings/keys", async (req, res) => {
  const parsed = z
    .object({
      modelscopeApiKey: z.string().trim().min(5),
      meshyApiKey: z.string().trim().min(5),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Both API keys are required" });
  }
  const { modelscopeApiKey, meshyApiKey } = parsed.data;

  // Meshy keys start with "msy_"; ModelScope keys start with "ms-".
  if (!meshyApiKey.startsWith("msy_")) {
    return res.status(400).json({ error: "Meshy API key should start with msy_" });
  }
  if (!(await validateModelScopeKey(modelscopeApiKey))) {
    return res.status(400).json({ error: "ModelScope API key was rejected (invalid or expired)" });
  }

  try {
    let content = "";
    try {
      content = await fs.readFile(ENV_FILE, "utf-8");
    } catch {
      content = "";
    }
    let lines = content.split(/\r?\n/).filter((l) => l.trim() !== "");
    lines = await upsertEnvKey(lines, "MODELSCOPE_API_KEY", modelscopeApiKey);
    lines = await upsertEnvKey(lines, "MESHY_API_KEY", meshyApiKey);
    await fs.writeFile(ENV_FILE, lines.join("\n") + "\n", "utf-8");

    // Apply to the running process so this instance works without a restart.
    process.env.MODELSCOPE_API_KEY = modelscopeApiKey;
    process.env.MESHY_API_KEY = meshyApiKey;
    return res.json({ ok: true, ...keysConfigured() });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ error: `Failed to save API keys: ${message}` });
  }
});

app.get("/api/v1/jobs", (_req, res) => res.json(jobs.list()));

app.post("/api/v1/jobs", (req, res) => {
  const parsed = z.object({ prompt: z.string().trim().min(2).max(1000) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "A prompt between 2 and 1000 characters is required" });
  }
  return res.status(202).json(jobs.create(parsed.data.prompt));
});

app.get("/api/v1/jobs/:id", (req, res) => {
  const job = jobs.get(req.params.id);
  return job ? res.json(job) : res.status(404).json({ error: "Job not found" });
});

app.post("/api/v1/jobs/:id/cancel", (req, res) => {
  const job = jobs.cancel(req.params.id);
  return job ? res.json(job) : res.status(404).json({ error: "Job not found" });
});

app.post("/api/v1/jobs/:id/resume", (req, res) => {
  const job = jobs.resume(req.params.id);
  return job ? res.status(202).json(job) : res.status(404).json({ error: "Job not found" });
});

app.get("/api/v1/jobs/:id/events", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).end();
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.flushHeaders();
  const send = (value: unknown) => res.write(`data: ${JSON.stringify(value)}\n\n`);
  send(job);
  const event = `job:${job.id}`;
  jobs.on(event, send);
  req.on("close", () => jobs.off(event, send));
});

/* Viewer manifest: everything the Three.js viewer needs to render the real asset. */
app.get("/api/v1/jobs/:id/viewer-manifest", async (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "Job not found" });
  if (job.status !== "SUCCEEDED") {
    return res.status(409).json({ error: "Job not completed" });
  }
  try {
    const jobDir = dataDirForJob(job);
    const base = `/api/v1/jobs/${req.params.id}/files`;
    const manifest = await buildViewerManifest(req.params.id, jobDir, base);
    return res.json(manifest);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ error: `viewer-manifest failed: ${message}` });
  }
});

/* Static artifact file serving (GLB, OBJ, textures, exports). */
app.get("/api/v1/jobs/:id/files/*splat", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "Job not found" });
  const raw = (req.params as unknown as { splat?: string | string[] }).splat;
  const fileRel = Array.isArray(raw) ? raw.join("/") : raw;
  if (!fileRel) return res.status(400).json({ error: "missing file path" });
  const root = dataDirForJob(job);
  const resolved = path.resolve(root, fileRel);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return res.status(400).json({ error: "invalid path" });
  }
  return res.sendFile(resolved, (err) => {
    if (err) res.status(404).json({ error: "file not found" });
  });
});

/* Export download (generated packages live under export/). */
app.get("/api/v1/jobs/:id/exports/download", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "Job not found" });
  const format = req.query.format === "usd" ? "usd" : "mjcf";
  const file = path.join(dataDirForJob(job), "export", format === "usd" ? "usd.zip" : "mjcf.zip");
  return res.sendFile(path.resolve(file), (err) => {
    if (err) res.status(404).json({ error: "export not found" });
  });
});

const portRaw = Number(process.env.PORT ?? 8787);
const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 8787;
app.listen(port, () => console.log(`SimByMeshy API listening on http://localhost:${port}`));

/* Non-blocking self-check: the pipeline spawns `PYTHON_BIN` for every stage, so
   a misconfigured interpreter (wrong env / missing packages) fails every job at
   the first stage. Probe it once at startup and surface a clear warning. */
{
  const pythonBin = process.env.PYTHON_BIN ?? "python";
  const check = spawn(
    pythonBin,
    ["-c", "import coacd,trimesh,pyvista,moderngl,mujoco,pxr", "print('ok')"],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, PYTHONPATH: path.resolve(REPO_ROOT, "scripts") },
      windowsHide: true,
    },
  );
  let out = "";
  check.stdout.on("data", (d: Buffer) => (out += d.toString()));
  check.on("error", (err) =>
    console.warn(`[startup] PYTHON_BIN "${pythonBin}" cannot be launched: ${err.message}`),
  );
  check.on("close", (code) => {
    if (code === 0 && out.includes("ok")) {
      console.log(`[startup] PYTHON_BIN "${pythonBin}" has all pipeline deps`);
    } else {
      console.warn(
        `[startup] PYTHON_BIN "${pythonBin}" did not pass the import check — ` +
          "live jobs will fail at the first stage. Verify .env PYTHON_BIN points " +
          "to the conda env created from requirements.txt.",
      );
    }
  });
}
