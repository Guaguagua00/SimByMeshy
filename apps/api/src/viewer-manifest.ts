import { promises as fs } from "node:fs";
import path from "node:path";

const HULL_COLORS = [
  "#6f5cff", "#00d6b9", "#ffba49", "#f264ff", "#39ddff", "#ff7a45",
  "#3fb950", "#e5534b", "#a371f7", "#79c0ff", "#d29922", "#f778ba",
];

export interface HullMeshData {
  id: string;
  color: string;
  center: number[];
  extents: number[];
  vertices: number[][];
  faces: number[][];
}

export interface ViewerPhysics {
  massKg: number;
  densityKgM3: number;
  centerOfMassM: number[];
  inertia: number[];
  staticFriction: number;
  dynamicFriction: number;
  restitution: number;
}

export interface ViewerManifest {
  assetId: string;
  name: string;
  dimensionsM: number[];
  scaleConfidence: number;
  physics: ViewerPhysics;
  visualModel: string;
  collisionCompound: string;
  hulls: HullMeshData[];
}

/** Minimal Wavefront OBJ reader (triangulated, world-space). */
export async function parseObj(filePath: string): Promise<{ vertices: number[][]; faces: number[][] }> {
  const text = await fs.readFile(filePath, "utf-8");
  const vertices: number[][] = [];
  const faces: number[][] = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === "v") {
      vertices.push([Number(parts[1]), Number(parts[2]), Number(parts[3])]);
    } else if (parts[0] === "f") {
      // "f a b c" or "f a/vt b/vt c/vt" — keep vertex indices only
      const idx = parts.slice(1).map((p) => Number(p.split("/")[0]!) - 1);
      if (idx.length >= 3) faces.push(idx);
    }
  }
  return { vertices, faces };
}

export async function buildViewerManifest(
  jobId: string,
  jobDir: string,
  basePath: string,
): Promise<ViewerManifest> {
  const readStage = async <T>(stage: string): Promise<T> => {
    const raw = await fs.readFile(path.join(jobDir, `${stage}.json`), "utf-8");
    return JSON.parse(raw) as T;
  };

  const [scale, coacd, physics, infer, config] = await Promise.all([
    readStage<{ scaled_bbox: number[]; confidence: number }>("scale"),
    readStage<{
      collision_hulls: Array<{
        id: string; obj: string; center: number[]; extents: number[];
      }>;
      collision_compound_glb: string;
    }>("coacd"),
    readStage<{
      mass_kg: number;
      effective_density_kg_m3: number;
      center_of_mass_m: number[];
      principal_inertia_kg_m2: number[];
    }>("physics"),
    readStage<{ object_category: string }>("infer"),
    readStage<{
      static_friction?: number;
      dynamic_friction?: number;
      restitution?: number;
    }>("stage_config"),
  ]);

  const hulls: HullMeshData[] = [];
  for (let i = 0; i < coacd.collision_hulls.length; i++) {
    const h = coacd.collision_hulls[i]!;
    const { vertices, faces } = await parseObj(path.join(jobDir, h.obj));
    hulls.push({
      id: h.id,
      color: HULL_COLORS[i % HULL_COLORS.length]!,
      center: h.center,
      extents: h.extents,
      vertices,
      faces,
    });
  }

  return {
    assetId: `asset_${jobId}`,
    name: infer.object_category ?? "asset",
    dimensionsM: scale.scaled_bbox,
    scaleConfidence: scale.confidence,
    physics: {
      massKg: physics.mass_kg,
      densityKgM3: physics.effective_density_kg_m3,
      centerOfMassM: physics.center_of_mass_m,
      inertia: physics.principal_inertia_kg_m2,
      staticFriction: config.static_friction ?? 0.5,
      dynamicFriction: config.dynamic_friction ?? 0.4,
      restitution: config.restitution ?? 0.2,
    },
    visualModel: `${basePath}/scaled/model.glb`,
    collisionCompound: `${basePath}/${coacd.collision_compound_glb.replace(/\\/g, "/")}`,
    hulls,
  };
}
