import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  CONTACT_DEFAULTS,
  DEFAULT_CONTACT,
  GROUND_MATERIAL,
  MATERIAL_LIBRARY,
  ROLLING_FRICTION,
  TORSIONAL_FRICTION,
} from "./materials.js";
import type { AssetSpec, Job, JobStatus, MaterialEstimate } from "./types.js";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "../../..");
const SCRIPTS_DIR = path.join(PROJECT_ROOT, "scripts");

export interface StageDef {
  status: JobStatus;
  progress: number;
  message: string;
  module?: string;
}

export const LIVE_STAGES: StageDef[] = [
  {
    status: "PROMPT_APPENDING",
    progress: 5,
    message: "Appending deterministic reconstruction constraints",
  },
  {
    status: "IMAGE_GENERATING",
    progress: 16,
    message: "Generating consistent multi-view images (Meshy)",
    module: "meshy_multiview",
  },
  {
    status: "MODEL_GENERATING",
    progress: 32,
    message: "Reconstructing the multi-view 3D model (Meshy)",
    module: "meshy",
  },
  {
    status: "GEOMETRY_NORMALIZING",
    progress: 43,
    message: "Normalizing mesh coordinates and topology",
    module: "normalize",
  },
  {
    status: "MULTIVIEW_RENDERING",
    progress: 53,
    message: "Rendering standard camera views",
    module: "render",
  },
  {
    status: "SCALE_MATERIAL_INFERRING",
    progress: 64,
    message: "Estimating real scale and material with Qwen-VL",
    module: "infer",
  },
  {
    status: "GEOMETRY_SCALING",
    progress: 72,
    message: "Applying the metric scale",
    module: "scale",
  },
  {
    status: "COLLISION_BUILDING",
    progress: 82,
    message: "Decomposing collision hulls and measuring hull-volume sum",
    module: "coacd",
  },
  {
    status: "PHYSICS_RESOLVING",
    progress: 89,
    message: "Computing mass and inertia from collision volume",
    module: "physics",
  },
  {
    status: "EXPORTING",
    progress: 94,
    message: "Writing MJCF and OpenUSD packages",
    module: "export",
  },
  { status: "VALIDATING", progress: 98, message: "Running asset validation", module: "validate" },
  { status: "SUCCEEDED", progress: 100, message: "Simulation-ready asset completed" },
];

const HULL_COLORS = [
  "#6f5cff",
  "#00d6b9",
  "#ffba49",
  "#f264ff",
  "#39ddff",
  "#ff7a45",
  "#3fb950",
  "#e5534b",
  "#a371f7",
  "#79c0ff",
  "#d29922",
  "#f778ba",
];

/** Which path produces the source image before Meshy Image-to-3D. */
function sourceImageMode(): "zimage" | "meshy-text" | "meshy-multiview" {
  const configured = process.env.SOURCE_IMAGE_MODE;
  if (configured === "zimage" || configured === "meshy-text") return configured;
  return "meshy-multiview";
}

/** Parse an env var as a positive number, falling back to `def` on anything
 *  malformed (e.g. `MESHY_TARGET_POLYCOUNT=abc` must not become NaN downstream). */
function envInt(name: string, def: number): number {
  const raw = process.env[name];
  const parsed = Number(raw);
  return raw !== undefined && Number.isFinite(parsed) && parsed > 0 ? parsed : def;
}

function sanitizeAssetName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return cleaned || "asset";
}

function jobDirFor(jobId: string): string {
  const dir = process.env.ARTIFACT_DIR ?? "./artifacts";
  return path.resolve(PROJECT_ROOT, dir, jobId);
}

/* ── Stage config ── */

interface StageConfig {
  job_id: string;
  prompt: string;
  final_prompt: string;
  object_name: string;
  source_mode: "zimage" | "meshy-text" | "meshy-multiview";
  modscope: { base_url: string; z_image_model: string; qwen_vl_model: string };
  meshy: {
    base_url: string;
    ai_model: string;
    image_model: string;
    enable_pbr: boolean;
    should_remesh: boolean;
    topology: string;
    target_polycount: number;
  };
  materials: Array<{ id: string; name: string }>;
  asset_name: string;
  coacd: Record<string, number>;
  max_hulls: number;
  counter_material: string;
  density_kg_m3?: number;
  static_friction?: number;
  dynamic_friction?: number;
  restitution?: number;
  torsional_friction?: number;
  rolling_friction?: number;
}

async function writeStageConfig(jobDir: string, cfg: StageConfig): Promise<void> {
  await fs.writeFile(path.join(jobDir, "stage_config.json"), JSON.stringify(cfg, null, 2), "utf-8");
}

function baseStageConfig(job: Job): StageConfig {
  return {
    job_id: job.id,
    prompt: job.prompt,
    final_prompt: job.finalPrompt,
    object_name: job.prompt.trim().slice(0, 64),
    source_mode: sourceImageMode(),
    modscope: {
      base_url: process.env.MODELSCOPE_BASE_URL ?? "https://api-inference.modelscope.cn",
      z_image_model: process.env.MODELSCOPE_Z_IMAGE_MODEL ?? "Tongyi-MAI/Z-Image",
      qwen_vl_model: process.env.MODELSCOPE_QWEN_VL_MODEL ?? "Qwen/Qwen3-VL-8B-Instruct",
    },
    meshy: {
      base_url: process.env.MESHY_BASE_URL ?? "https://api.meshy.ai",
      ai_model: process.env.MESHY_AI_MODEL ?? "latest",
      image_model: process.env.MESHY_IMAGE_MODEL ?? "nano-banana-2",
      enable_pbr: true,
      should_remesh: true,
      topology: "triangle",
      target_polycount: envInt("MESHY_TARGET_POLYCOUNT", 20000),
    },
    materials: Object.values(MATERIAL_LIBRARY).map((m) => ({ id: m.id, name: m.name })),
    asset_name: sanitizeAssetName(job.prompt),
    coacd: {
      target_faces: 40000,
      threshold: 0.05,
      resolution: 2000,
      preprocess_resolution: 30,
      mcts_iterations: 150,
      max_ch_vertex: 128,
      max_convex_hull: 64,
    },
    max_hulls: 64,
    counter_material: GROUND_MATERIAL,
  };
}

/* ── Python stage runner ── */

function runStageModule(module: string, jobDir: string): Promise<void> {
  const pythonBin = process.env.PYTHON_BIN ?? "python";
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin, ["-m", `pipeline.${module}`, jobDir], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, PYTHONPATH: SCRIPTS_DIR },
      windowsHide: true,
    });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
    });
    child.on("error", (err) => reject(new Error(`failed to launch ${module}: ${err.message}`)));
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`${module} exited ${code}: ${stderr.slice(-600)}`));
      } else {
        resolve();
      }
    });
  });
}

/* ── Stage JSON access ── */

async function readStageJson<T>(jobDir: string, stage: string): Promise<T> {
  const raw = await fs.readFile(path.join(jobDir, `${stage}.json`), "utf-8");
  return JSON.parse(raw) as T;
}

async function stageCompleted(jobDir: string, stage: string): Promise<boolean> {
  try {
    const output = await readStageJson<{ ok?: boolean }>(jobDir, stage);
    return output.ok === true;
  } catch {
    return false;
  }
}

/* ── Material resolution after VLM infer ── */

interface InferOutput {
  ok: boolean;
  object_category: string;
  dimensions_m: { x: number; y: number; z: number };
  dimension_range_m: { min_m: Record<string, number>; max_m: Record<string, number> };
  scale_confidence: number;
  materials: Array<{
    region: string;
    canonical_material_id: string;
    fraction: number;
    construction: "solid" | "shell" | "coating";
    estimated_thickness_m: number | null;
    visible_evidence: string[];
    confidence: number;
  }>;
  warnings: string[];
}

async function resolveInferenceIntoConfig(jobDir: string, cfg: StageConfig): Promise<void> {
  const infer = await readStageJson<InferOutput>(jobDir, "infer");
  if (!infer.materials?.length) {
    throw new Error("VLM returned no materials");
  }
  // pick the dominant material (largest fraction)
  const dominant = [...infer.materials].sort((a, b) => b.fraction - a.fraction)[0]!;
  const props = MATERIAL_LIBRARY[dominant.canonical_material_id];
  if (!props) {
    throw new Error(`material ${dominant.canonical_material_id} not in library`);
  }
  const contact = CONTACT_DEFAULTS[dominant.canonical_material_id] ?? DEFAULT_CONTACT;

  cfg.asset_name = sanitizeAssetName(infer.object_category || cfg.asset_name);
  cfg.density_kg_m3 = props.densityKgM3;
  cfg.static_friction = contact.staticFriction;
  cfg.dynamic_friction = contact.dynamicFriction;
  cfg.restitution = contact.restitution;
  cfg.torsional_friction = TORSIONAL_FRICTION;
  cfg.rolling_friction = ROLLING_FRICTION;
  await writeStageConfig(jobDir, cfg);
}

/* ── AssetSpec assembly ── */

interface ScaleOutput {
  scaled_bbox: [number, number, number];
  surface_area_m2: number;
  confidence: number;
  source: string;
  warnings: string[];
}
interface NormalizeOutput {
  geometry: {
    triangles: number;
    vertices: number;
    connected_components: number;
    watertight: boolean;
    volume_units3: number | null;
    surface_area_units2: number | null;
  };
  normalized_glb: string;
}
interface CoacdOutput {
  collision_hulls: Array<{
    id: string;
    obj: string;
    vertices: number;
    faces: number;
    volume_m3: number;
    center: number[];
    extents: number[];
  }>;
  total_hulls: number;
  total_triangles: number;
  source_volume_m3: number | null;
  collision_hull_volume_sum_m3: number;
  volume_expansion_ratio: number | null;
  collision_volume_method: string;
}
interface PhysicsOutput {
  mass_kg: number;
  effective_density_kg_m3: number;
  center_of_mass_m: number[];
  principal_inertia_kg_m2: number[];
  inertia_source: string;
}
interface ValidateOutput {
  status: "PASS" | "WARN" | "FAIL";
  passed: number;
  failed: number;
  warnings: number;
}
interface MeshyOutput {
  task_id: string;
  source_image_task_id?: string;
  artifacts: { glb: string; obj: string | null };
  textures: string[];
}

async function assembleAssetSpec(job: Job, jobDir: string, cfg: StageConfig): Promise<AssetSpec> {
  const [infer, scale, normalize, coacd, physics, validate, meshy] = await Promise.all([
    readStageJson<InferOutput>(jobDir, "infer"),
    readStageJson<ScaleOutput>(jobDir, "scale"),
    readStageJson<NormalizeOutput>(jobDir, "normalize"),
    readStageJson<CoacdOutput>(jobDir, "coacd"),
    readStageJson<PhysicsOutput>(jobDir, "physics"),
    readStageJson<ValidateOutput>(jobDir, "validate"),
    readStageJson<MeshyOutput>(jobDir, "meshy"),
  ]);

  const materials: MaterialEstimate[] = infer.materials.map((m) => {
    const lib = MATERIAL_LIBRARY[m.canonical_material_id];
    return {
      id: m.canonical_material_id,
      name: lib?.name ?? m.canonical_material_id,
      color: lib?.color ?? "#8b949e",
      fraction: m.fraction,
      region: m.region,
      densityKgM3: lib?.densityKgM3 ?? 0,
      densityRange: lib?.densityRange ?? [0, 0],
      confidence: m.confidence,
      construction: m.construction,
      thicknessM: m.estimated_thickness_m ?? undefined,
    };
  });

  const warnings = [...(infer.warnings ?? []), ...(scale.warnings ?? [])];

  return {
    schemaVersion: "0.1",
    assetId: `asset_${job.id}`,
    name: cfg.asset_name,
    dimensionsM: scale.scaled_bbox ?? [
      infer.dimensions_m.x,
      infer.dimensions_m.y,
      infer.dimensions_m.z,
    ],
    scaleConfidence: scale.confidence,
    geometry: {
      triangles: normalize.geometry.triangles,
      vertices: normalize.geometry.vertices,
      meshes: 1,
      connectedComponents: normalize.geometry.connected_components,
      collisionHulls: coacd.total_hulls,
      collisionTriangles: coacd.total_triangles,
      sourceVolumeM3: coacd.source_volume_m3,
      collisionHullVolumeSumM3: coacd.collision_hull_volume_sum_m3,
      volumeExpansionRatio: coacd.volume_expansion_ratio,
      surfaceAreaM2: scale.surface_area_m2,
      watertight: normalize.geometry.watertight,
      collisionVolumeMethod: "hull_volume_sum",
    },
    physics: {
      massKg: physics.mass_kg,
      effectiveDensityKgM3: physics.effective_density_kg_m3,
      centerOfMassM: physics.center_of_mass_m as [number, number, number],
      principalInertiaKgM2: physics.principal_inertia_kg_m2 as [number, number, number],
      staticFriction: cfg.static_friction ?? DEFAULT_CONTACT.staticFriction,
      dynamicFriction: cfg.dynamic_friction ?? DEFAULT_CONTACT.dynamicFriction,
      restitution: cfg.restitution ?? DEFAULT_CONTACT.restitution,
      torsionalFriction: cfg.torsional_friction ?? TORSIONAL_FRICTION,
      rollingFriction: cfg.rolling_friction ?? ROLLING_FRICTION,
      counterMaterial: cfg.counter_material,
    },
    materials,
    hulls: coacd.collision_hulls.map((h, i) => ({
      id: h.id,
      obj: h.obj,
      color: HULL_COLORS[i % HULL_COLORS.length]!,
      volumeM3: h.volume_m3,
      center: h.center as [number, number, number],
      extents: h.extents as [number, number, number],
    })),
    validation: {
      status: validate.status,
      passed: validate.passed,
      failed: validate.failed,
      warnings: validate.warnings,
    },
    provenance: {
      scale: scale.source,
      material: "ModelScope Qwen3-VL",
      density: `material-library@0.1:${materials[0]?.id ?? "unknown"}`,
      volume: "sum of CoACD hull volumes (not a Boolean union)",
      inertia: physics.inertia_source,
      pipelineMode: "live",
      meshyTaskId: meshy.task_id ?? "",
      meshyMultiViewTaskId: meshy.source_image_task_id ?? "",
    },
    warnings,
  };
}

/* ── Public runner ── */

/** Reassemble a persisted job after rerunning local geometry stages. */
export async function refreshPersistedAsset(jobDir: string): Promise<Job> {
  const jobPath = path.join(jobDir, "job.json");
  const [jobRaw, cfgRaw] = await Promise.all([
    fs.readFile(jobPath, "utf-8"),
    fs.readFile(path.join(jobDir, "stage_config.json"), "utf-8"),
  ]);
  const job = JSON.parse(jobRaw) as Job;
  const cfg = JSON.parse(cfgRaw) as StageConfig;
  job.asset = await assembleAssetSpec(job, jobDir, cfg);
  await fs.writeFile(jobPath, JSON.stringify(job), "utf-8");
  return job;
}

export async function runLivePipeline(job: Job, onUpdate: (job: Job) => void): Promise<void> {
  const jobDir = jobDirFor(job.id);
  await fs.mkdir(jobDir, { recursive: true });
  const freshCfg = baseStageConfig(job);
  let cfg = freshCfg;
  try {
    const persisted = JSON.parse(
      await fs.readFile(path.join(jobDir, "stage_config.json"), "utf-8"),
    ) as Partial<StageConfig>;
    cfg = {
      ...freshCfg,
      ...persisted,
      job_id: job.id,
      prompt: job.prompt,
      final_prompt: job.finalPrompt,
      modscope: { ...freshCfg.modscope, ...persisted.modscope },
      meshy: { ...freshCfg.meshy, ...persisted.meshy },
    };
  } catch {
    // New jobs do not have a persisted config yet.
  }
  await writeStageConfig(jobDir, cfg);

  // Keep legacy source paths available, while native Meshy multi-view is the
  // production default. Only the source-image stage differs between paths.
  const stages = LIVE_STAGES.filter(
    (s) => cfg.source_mode !== "meshy-text" || s.status !== "IMAGE_GENERATING",
  ).map((s) =>
    cfg.source_mode === "zimage" && s.status === "IMAGE_GENERATING"
      ? { ...s, message: "Generating the source image (ModelScope Z-Image)", module: "zimage" }
      : s,
  );

  for (const stage of stages) {
    if (job.status === "CANCELLED") return;

    // Persisted stage outputs are checkpoints. On API/worker restart, skip every
    // completed stage so paid provider tasks and expensive geometry work are not
    // repeated. Restore inference-derived physics config before later stages.
    if (stage.module && (await stageCompleted(jobDir, stage.module))) {
      if (stage.module === "infer") {
        await resolveInferenceIntoConfig(jobDir, cfg);
      }
      continue;
    }

    Object.assign(job, {
      status: stage.status,
      progress: stage.progress,
      stageMessage: stage.message,
      updatedAt: new Date().toISOString(),
    });
    // Publish stage entry before starting a long-running worker. Otherwise the
    // UI keeps showing the preceding stage until this worker has completed.
    onUpdate(job);
    if (stage.module) {
      await runStageModule(stage.module, jobDir);
      if (stage.module === "infer") {
        await resolveInferenceIntoConfig(jobDir, cfg);
      }
    }
    // Assemble the final AssetSpec BEFORE notifying the frontend so a SUCCEEDED
    // job always carries its asset (fixes a blank viewer on completion).
    if (stage.status === "SUCCEEDED") {
      job.asset = await assembleAssetSpec(job, jobDir, cfg);
    }
    job.updatedAt = new Date().toISOString();
    onUpdate(job);
  }
}
