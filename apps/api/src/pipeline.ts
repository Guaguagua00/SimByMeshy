import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import path from "node:path";
import { appendPrompt } from "./prompt.js";
import { buildDemoAsset } from "./demo-asset.js";
import { runLivePipeline } from "./live-pipeline.js";
import type { Job, JobStatus } from "./types.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
const EXAMPLES_DIR = path.join(REPO_ROOT, "examples");

/** Resolved lazily: `process.env` is not populated until server.ts runs
 *  `dotenv.config()` in its module body, which happens AFTER this module is
 *  imported (ESM evaluates dependencies first). Reading it at module load would
 *  always fall back to "./artifacts" and ignore the .env value. */
function artifactDir(): string {
  return path.resolve(REPO_ROOT, process.env.ARTIFACT_DIR ?? "./artifacts");
}

const demoStages: Array<[JobStatus, number, string]> = [
  ["PROMPT_APPENDING", 5, "Appending deterministic reconstruction constraints"],
  ["IMAGE_GENERATING", 16, "Generating the source image"],
  ["MODEL_GENERATING", 32, "Generating the textured 3D model"],
  ["GEOMETRY_NORMALIZING", 43, "Normalizing mesh coordinates and topology"],
  ["MULTIVIEW_RENDERING", 53, "Rendering standard camera views"],
  ["SCALE_MATERIAL_INFERRING", 64, "Estimating real scale and material with Qwen-VL"],
  ["GEOMETRY_SCALING", 72, "Applying the metric scale"],
  ["COLLISION_BUILDING", 82, "Decomposing collision hulls and measuring hull-volume sum"],
  ["PHYSICS_RESOLVING", 89, "Computing mass and inertia from collision volume"],
  ["EXPORTING", 94, "Writing MJCF and OpenUSD packages"],
  ["VALIDATING", 98, "Running asset validation"],
  ["SUCCEEDED", 100, "Simulation-ready asset completed"],
];

const TERMINAL_STATUSES = new Set<JobStatus>(["SUCCEEDED", "FAILED", "CANCELLED"]);
const RUN_LOCK_STALE_MS = 2 * 60 * 1000;

async function acquireRunLock(jobId: string): Promise<(() => Promise<void>) | null> {
  const dir = path.join(artifactDir(), jobId);
  const lockPath = path.join(dir, ".pipeline.lock");
  await fs.mkdir(dir, { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await fs.open(lockPath, "wx");
      await handle.writeFile(
        JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }),
      );
      const heartbeat = setInterval(() => {
        const now = new Date();
        void fs.utimes(lockPath, now, now).catch(() => undefined);
      }, 30_000);
      return async () => {
        clearInterval(heartbeat);
        await handle.close().catch(() => undefined);
        await fs.unlink(lockPath).catch(() => undefined);
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw err;
      const stat = await fs.stat(lockPath).catch(() => null);
      if (!stat || Date.now() - stat.mtimeMs <= RUN_LOCK_STALE_MS) return null;
      await fs.unlink(lockPath).catch(() => undefined);
    }
  }
  return null;
}

function pipelineMode(): string {
  return process.env.PIPELINE_MODE ?? "live";
}

export class JobStore extends EventEmitter {
  private jobs = new Map<string, Job>();
  private running = new Set<string>();
  private persistQueues = new Map<string, Promise<void>>();

  constructor() {
    super();
    if (pipelineMode() === "live") void this.loadPersisted();
    void this.loadExamples();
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

  resume(id: string) {
    const job = this.jobs.get(id);
    if (!job || this.running.has(id) || job.status === "SUCCEEDED") return job;
    delete job.error;
    this.update(job, job.status, job.progress, "Resuming from saved stage checkpoints");
    void this.run(job);
    return job;
  }

  /** Load persisted jobs and resume interrupted live pipelines from stage checkpoints. */
  private async loadPersisted(): Promise<void> {
    try {
      const entries = await fs.readdir(artifactDir(), { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          const raw = await fs.readFile(path.join(artifactDir(), entry.name, "job.json"), "utf-8");
          const job = JSON.parse(raw) as Job;
          if (job?.id) {
            this.jobs.set(job.id, job);
            if (!TERMINAL_STATUSES.has(job.status)) {
              Object.assign(job, {
                stageMessage: "Resuming interrupted pipeline",
                updatedAt: new Date().toISOString(),
              });
              this.persist(job);
              void this.run(job);
            }
          }
        } catch {
          /* not a job directory */
        }
      }
    } catch {
      /* artifacts dir does not exist yet */
    }
  }

  private async loadExamples(): Promise<void> {
    try {
      const entries = await fs.readdir(EXAMPLES_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          const raw = await fs.readFile(path.join(EXAMPLES_DIR, entry.name, "job.json"), "utf-8");
          const job = JSON.parse(raw) as Job;
          job.id = `example:${entry.name}`;
          job.isExample = true;
          job.exampleSlug = entry.name;
          if (job.asset) {
            job.asset.assetId = `example_${entry.name}`;
            const validation = JSON.parse(
              await fs.readFile(path.join(EXAMPLES_DIR, entry.name, "validate.json"), "utf-8"),
            ) as {
              status: "PASS" | "WARN" | "FAIL";
              passed: number;
              failed: number;
              warnings: number;
            };
            job.asset.validation = validation;
          }
          this.jobs.set(job.id, job);
        } catch {
          /* not a valid example directory */
        }
      }
    } catch {
      /* examples are optional in custom deployments */
    }
  }

  private persist(job: Job): void {
    if (pipelineMode() !== "live") return;
    // Snapshot before asynchronous filesystem work; the pipeline mutates the
    // same Job object as it advances to the next stage.
    const serialized = JSON.stringify(job);
    const previous = this.persistQueues.get(job.id) ?? Promise.resolve();
    const queued = previous
      .catch(() => {
        /* keep later snapshots writable after an earlier best-effort failure */
      })
      .then(async () => {
        await fs.mkdir(path.join(artifactDir(), job.id), { recursive: true });
        await fs.writeFile(path.join(artifactDir(), job.id, "job.json"), serialized, "utf-8");
      });
    this.persistQueues.set(job.id, queued);
    void queued.catch(() => {
      /* persistence is best-effort */
    });
  }

  private update(job: Job, status: JobStatus, progress: number, stageMessage: string) {
    Object.assign(job, { status, progress, stageMessage, updatedAt: new Date().toISOString() });
    this.persist(job);
    this.emit(`job:${job.id}`, job);
  }

  private async run(job: Job) {
    if (this.running.has(job.id)) return;
    this.running.add(job.id);
    let releaseLock: (() => Promise<void>) | null = null;
    const mode = pipelineMode();
    try {
      if (mode === "live") {
        releaseLock = await acquireRunLock(job.id);
        if (!releaseLock) {
          if (!TERMINAL_STATUSES.has(job.status)) {
            setTimeout(() => void this.run(job), RUN_LOCK_STALE_MS + 5_000);
          }
          return;
        }
      }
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
    } finally {
      if (releaseLock) await releaseLock();
      this.running.delete(job.id);
    }
  }
}
