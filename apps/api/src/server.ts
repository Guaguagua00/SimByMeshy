import dotenv from "dotenv";
import cors from "cors";
import express from "express";
import path from "node:path";
import { z } from "zod";
import { JobStore } from "./pipeline.js";
import { buildViewerManifest } from "./viewer-manifest.js";

// `npm run --workspace` runs with cwd=apps/api, so resolve .env from the repo root.
dotenv.config({ path: path.resolve(import.meta.dirname, "../../../.env") });

const app = express();
const jobs = new JobStore();
app.use(cors({ origin: process.env.WEB_ORIGIN ?? "http://localhost:5173" }));
app.use(express.json({ limit: "64kb" }));

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const ARTIFACT_DIR = path.resolve(REPO_ROOT, process.env.ARTIFACT_DIR ?? "./artifacts");

app.get("/api/v1/health", (_req, res) =>
  res.json({ status: "ok", mode: process.env.PIPELINE_MODE ?? "live" }),
);

app.get("/api/v1/jobs", (_req, res) => res.json(jobs.list()));

app.post("/api/v1/jobs", (req, res) => {
  const parsed = z
    .object({ prompt: z.string().trim().min(2).max(1000) })
    .safeParse(req.body);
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
    const jobDir = path.join(ARTIFACT_DIR, req.params.id);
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
  const raw = (req.params as unknown as { splat?: string | string[] }).splat;
  const fileRel = Array.isArray(raw) ? raw.join("/") : raw;
  if (!fileRel) return res.status(400).json({ error: "missing file path" });
  const resolved = path.resolve(ARTIFACT_DIR, req.params.id, fileRel);
  if (!resolved.startsWith(path.resolve(ARTIFACT_DIR))) {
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
  const file = path.join(ARTIFACT_DIR, req.params.id, "export", format === "usd" ? "usd.zip" : "mjcf.zip");
  return res.sendFile(path.resolve(file), (err) => {
    if (err) res.status(404).json({ error: "export not found" });
  });
});

const port = Number(process.env.PORT ?? 8787);
app.listen(port, () => console.log(`SimReady API listening on http://localhost:${port}`));
