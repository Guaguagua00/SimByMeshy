/* Shared types mirroring @sim-by-meshy/api */

export type JobStatus =
  | "CREATED"
  | "PROMPT_APPENDING"
  | "IMAGE_GENERATING"
  | "MODEL_GENERATING"
  | "GEOMETRY_NORMALIZING"
  | "MULTIVIEW_RENDERING"
  | "SCALE_MATERIAL_INFERRING"
  | "GEOMETRY_SCALING"
  | "COLLISION_BUILDING"
  | "PHYSICS_RESOLVING"
  | "EXPORTING"
  | "VALIDATING"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED";

export interface MaterialEstimate {
  id: string;
  name: string;
  color: string;
  fraction: number;
  region: string;
  densityKgM3: number;
  densityRange: [number, number];
  confidence: number;
  construction: "solid" | "shell" | "coating";
  thicknessM?: number;
}

export interface HullSpec {
  id: string;
  obj: string;
  color: string;
  volumeM3: number;
  center: [number, number, number];
  extents: [number, number, number];
}

/* Viewer manifest: real asset data for the Three.js viewer */
export interface ViewerHull {
  id: string;
  color: string;
  center: number[];
  extents: number[];
  vertices: number[][];
  faces: number[][];
}

export interface ViewerManifest {
  assetId: string;
  name: string;
  dimensionsM: number[];
  scaleConfidence: number;
  physics: {
    massKg: number;
    densityKgM3: number;
    centerOfMassM: number[];
    inertia: number[];
    staticFriction: number;
    dynamicFriction: number;
    restitution: number;
  };
  visualModel: string;
  collisionCompound: string;
  hulls: ViewerHull[];
}

export interface AssetSpec {
  schemaVersion: "0.1";
  assetId: string;
  name: string;
  dimensionsM: [number, number, number];
  scaleConfidence: number;
  geometry: {
    triangles: number;
    vertices: number;
    meshes: number;
    connectedComponents: number;
    collisionHulls: number;
    collisionTriangles: number;
    sourceVolumeM3: number;
    collisionHullVolumeSumM3: number;
    /** Compatibility for persisted jobs produced before the volume rename. */
    coacdUnionVolumeM3?: number;
    volumeExpansionRatio: number;
    surfaceAreaM2: number;
    watertight: boolean;
    collisionVolumeMethod: "hull_volume_sum" | "demo_analytic";
  };
  physics: {
    massKg: number;
    effectiveDensityKgM3: number;
    centerOfMassM: [number, number, number];
    principalInertiaKgM2: [number, number, number];
    staticFriction: number;
    dynamicFriction: number;
    restitution: number;
    torsionalFriction: number;
    rollingFriction: number;
    counterMaterial: string;
  };
  materials: MaterialEstimate[];
  hulls: HullSpec[];
  validation: {
    status: "PASS" | "WARN" | "FAIL";
    passed: number;
    failed: number;
    warnings: number;
  };
  provenance: Record<string, string>;
  warnings: string[];
}

export interface Job {
  id: string;
  prompt: string;
  finalPrompt: string;
  status: JobStatus;
  progress: number;
  stageMessage: string;
  createdAt: string;
  updatedAt: string;
  error?: string;
  asset?: AssetSpec;
  isExample?: boolean;
  exampleSlug?: string;
}

export interface KeysStatus {
  mode: string;
  modelscope: boolean;
  meshy: boolean;
}
