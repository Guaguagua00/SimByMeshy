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
  obj: string; // relative artifact path, e.g. collision/hull_000.obj
  color: string;
  volumeM3: number;
  center: [number, number, number];
  extents: [number, number, number];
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
    sourceVolumeM3: number | null;
    collisionHullVolumeSumM3: number;
    volumeExpansionRatio: number | null;
    surfaceAreaM2: number | null;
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
