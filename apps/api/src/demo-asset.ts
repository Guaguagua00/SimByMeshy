import type { AssetSpec } from "./types.js";

export function buildDemoAsset(id: string, prompt: string): AssetSpec {
  const volume = 0.000167;
  const density = 2400;
  const mass = volume * density;
  return {
    schemaVersion: "0.1", assetId: `asset_${id}`, name: prompt.slice(0, 48),
    dimensionsM: [0.12, 0.12, 0.15], scaleConfidence: 0.81,
    geometry: {
      triangles: 48216, vertices: 28104, meshes: 1, connectedComponents: 1,
      collisionHulls: 4, collisionTriangles: 192, sourceVolumeM3: 0.000158,
      collisionHullVolumeSumM3: volume, volumeExpansionRatio: 0.057, surfaceAreaM2: 0.06967,
      watertight: true, collisionVolumeMethod: "demo_analytic"
    },
    physics: {
      massKg: mass, effectiveDensityKgM3: density, centerOfMassM: [-0.0015, 0.0009, 0.0715],
      principalInertiaKgM2: [0.0007, 0.0007, 0.0004], staticFriction: 0.48,
      dynamicFriction: 0.40, restitution: 0.25, torsionalFriction: 0.005,
      rollingFriction: 0.0001, counterMaterial: "concrete.default"
    },
    materials: [{
      id: "ceramic.glazed", name: "glazed ceramic", color: "#b8ff28", fraction: 1,
      region: "body and handle", densityKgM3: density, densityRange: [2200, 2600],
      confidence: 0.86, construction: "shell", thicknessM: 0.004
    }],
    hulls: [
      {id: "hull_000", obj: "collision/hull_000.obj", color: "#6f5cff", volumeM3: 4.2e-5, center: [0, 0, 0.035], extents: [0.096, 0.096, 0.07]},
      {id: "hull_001", obj: "collision/hull_001.obj", color: "#00d6b9", volumeM3: 5.1e-5, center: [0, 0, 0.105], extents: [0.108, 0.108, 0.07]},
      {id: "hull_002", obj: "collision/hull_002.obj", color: "#ffba49", volumeM3: 1.4e-5, center: [0.065, 0, 0.105], extents: [0.045, 0.025, 0.025]},
      {id: "hull_003", obj: "collision/hull_003.obj", color: "#f264ff", volumeM3: 1.4e-5, center: [0.065, 0, 0.060], extents: [0.045, 0.025, 0.025]}
    ],
    validation: {status: "PASS", passed: 61, failed: 0, warnings: 0},
    provenance: {scale: "ModelScope Qwen-VL + category prior", material: "ModelScope Qwen-VL", density: "material-library@0.1", volume: "analytic demo collision volume", pipelineMode: "demo"},
    warnings: []
  };
}
