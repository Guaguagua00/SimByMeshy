import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import path from "node:path";
import { appendPrompt } from "./prompt.js";
import { buildDemoAsset } from "./demo-asset.js";
import { runLivePipeline } from "./live-pipeline.js";
import type { Job, JobStatus } from "./types.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const ARTIFACT_DIR = path.resolve(REPO_ROOT, process.env.ARTIFACT_DIR ?? "./artifacts");

const demoStages: Array<[JobStatus, number, string]> = [
  ["PROMPT_APPENDING", 5, "Appending deterministic reconstruction constraints"],
  ["IMAGE_GENERATING", 16, "Generating the source image"],
  ["MODEL_GENERATING", 32, "Generating the textured 3D model"],
  ["GEOMETRY_NORMALIZING", 43, "Normalizing mesh coordinates and topology"],
  ["MULTIVIEW_RENDERING", 53, "Rendering standard camera views"],
  ["SCALE_MATERIAL_INFERRING", 64, "Estimating real scale and material with Qwen-VL"],
  ["GEOMETRY_SCALING", 72, "Applying the metric scale"],
  ["COLLISION_BUILDING", 82, "Decomposing collision hulls and computing union volume"],
  ["PHYSICS_RESOLVING", 89, "Computing mass and inertia from hull union volume"],
  ["EXPORTING", 94, "Writing MJCF and OpenUSD packages"],
  ["VALIDATING", 98, "Running asset validation"],
  ["SUCCEEDED", 100, "Simulation-ready asset completed"],
];

function pipelineMode(): string {
  return process.env.PIPELINE_MODE ?? "live";
}

export class JobStore extends EventEmitter {
  private jobs = new Map<string, Job>();

  constructor() {
    super();
    if (pipelineMode() === "live") void this.loadPersisted();
  }

  create(prompt: string): Job {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const job: Job = {
      id,
      prompt,
      finalPrompt: appendPrompt(prompt),
      status: "CREATED",
      progress: 0,
      stageMessage: "Queued",
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(id, job);
    this.persist(job);
    void this.run(job);
    return job;
  }

  get(id: string) {
    return this.jobs.get(id);
  }

  list() {
    return [...this.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  cancel(id: string) {
    const job = this.jobs.get(id);
    if (job && job.status !== "SUCCEEDED" && job.status !== "FAILED") {
      this.update(job, "CANCELLED", job.progress, "Cancelled");
    }
    return job;
  }

  /** Load completed jobs from disk so completed assets survive server restarts. */
  private async loadPersisted(): Promise<void> {
    try {
      const entries = await fs.readdir(ARTIFACT_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          const raw = await fs.readFile(path.join(ARTIFACT_DIR, entry.name, "job.json"), "utf-8");
          const job = JSON.parse(raw) as Job;
          if (job?.id) this.jobs.set(job.id, job);
        } catch {
          /* not a job directory */
        }
      }
    } catch {
      /* artifacts dir does not exist yet */
    }
  }

  private persist(job: Job): void {
    if (pipelineMode() !== "live") return;
    void fs
      .mkdir(path.join(ARTIFACT_DIR, job.id), { recursive: true })
      .then(() => fs.writeFile(path.join(ARTIFACT_DIR, job.id, "job.json"), JSON.stringify(job), "utf-8"))
      .catch(() => {
        /* persistence is best-effort */
      });
  }

  private update(job: Job, status: JobStatus, progress: number, stageMessage: string) {
    Object.assign(job, { status, progress, stageMessage, updatedAt: new Date().toISOString() });
    this.persist(job);
    this.emit(`job:${job.id}`, job);
  }

  private async run(job: Job) {
    const mode = pipelineMode();
    try {
      if (mode === "demo") {
        for (const [status, progress, message] of demoStages) {
          if (job.status === "CANCELLED") return;
          await new Promise((resolve) => setTimeout(resolve, 280));
          if (status === "SUCCEEDED") job.asset = buildDemoAsset(job.id, job.prompt);
          this.update(job, status, progress, message);
        }
        return;
      }
      // Live mode: real providers + geometry/physics workers.
      // runLivePipeline emits the final SUCCEEDED update with the asset attached.
      await runLivePipeline(job, (updated) => {
        this.persist(updated);
        this.emit(`job:${job.id}`, updated);
      });
      if (job.status !== "CANCELLED" && job.status !== "SUCCEEDED") {
        this.update(job, "SUCCEEDED", 100, "Simulation-ready asset completed");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.update(job, "FAILED", job.progress, "Pipeline failed");
      job.error = message;
      this.persist(job);
      this.emit(`job:${job.id}`, job);
    }
  }
}
