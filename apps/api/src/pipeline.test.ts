import { describe, expect, it } from "vitest";
import { appendPrompt } from "./prompt.js";
import { buildDemoAsset } from "./demo-asset.js";
import { MATERIAL_LIBRARY } from "./materials.js";

describe("appendPrompt", () => {
  it("preserves the original prompt and appends deterministic constraints", () => {
    const result = appendPrompt("white ceramic mug");
    expect(result.startsWith("white ceramic mug,")).toBe(true);
    expect(result).toContain("single isolated object: white ceramic mug");
  });

  it("uses objectName when provided separately", () => {
    const result = appendPrompt("a nice white mug with a curved handle", "white ceramic mug");
    expect(result.startsWith("a nice white mug with a curved handle,")).toBe(true);
    expect(result).toContain("single isolated object: white ceramic mug");
    /* The full original prompt should be preserved */
    expect(result).toContain("curved handle");
  });

  it("throws on empty prompt", () => {
    expect(() => appendPrompt("")).toThrow();
  });

  it("throws on empty objectName", () => {
    expect(() => appendPrompt("mug", "")).toThrow();
  });
});

describe("buildDemoAsset", () => {
  it("returns a valid AssetSpec with all required fields", () => {
    const asset = buildDemoAsset("test-1", "ceramic mug");
    expect(asset.schemaVersion).toBe("0.1");
    expect(asset.assetId).toBe("asset_test-1");
    expect(asset.name).toBe("ceramic mug");
    expect(asset.dimensionsM).toHaveLength(3);
    expect(asset.geometry.watertight).toBe(true);
    expect(asset.physics.massKg).toBeGreaterThan(0);
    expect(asset.physics.principalInertiaKgM2).toHaveLength(3);
    expect(asset.materials.length).toBeGreaterThan(0);
    expect(asset.hulls.length).toBeGreaterThan(0);
    expect(asset.validation.status).toBe("PASS");
  });

  it("computes mass from volume and density", () => {
    const asset = buildDemoAsset("test-2", "mug");
    const expectedMass = asset.geometry.collisionHullVolumeSumM3 * asset.physics.effectiveDensityKgM3;
    expect(asset.physics.massKg).toBeCloseTo(expectedMass, 5);
  });

  it("has all convex hull components with valid extents", () => {
    const asset = buildDemoAsset("test-3", "mug");
    for (const hull of asset.hulls) {
      expect(hull.obj).toMatch(/^collision\/hull_\d{3}\.obj$/);
      expect(hull.extents).toHaveLength(3);
      expect(hull.extents[0]).toBeGreaterThan(0);
      expect(hull.extents[2]).toBeGreaterThan(0);
      expect(hull.volumeM3).toBeGreaterThan(0);
      expect(hull.color).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("has materials with valid density ranges", () => {
    const asset = buildDemoAsset("test-4", "mug");
    for (const mat of asset.materials) {
      expect(mat.densityKgM3).toBeGreaterThanOrEqual(mat.densityRange[0]!);
      expect(mat.densityKgM3).toBeLessThanOrEqual(mat.densityRange[1]!);
      expect(mat.fraction).toBeGreaterThan(0);
      expect(mat.fraction).toBeLessThanOrEqual(1);
    }
  });

  it("truncates long names to 48 characters", () => {
    const longName = "a very long description of a complex object with many details";
    const asset = buildDemoAsset("test-5", longName);
    expect(asset.name.length).toBeLessThanOrEqual(48);
  });
});

describe("MATERIAL_LIBRARY", () => {
  it("contains the required default materials", () => {
    expect(MATERIAL_LIBRARY["ceramic.glazed"]).toBeDefined();
    expect(MATERIAL_LIBRARY["plastic.matte"]).toBeDefined();
    expect(MATERIAL_LIBRARY["rubber.general"]).toBeDefined();
    expect(MATERIAL_LIBRARY["wood.generic"]).toBeDefined();
  });

  it("has valid density ranges for all materials", () => {
    for (const [id, mat] of Object.entries(MATERIAL_LIBRARY)) {
      expect(mat.densityKgM3, `${id}: densityKgM3 in range`).toBeGreaterThanOrEqual(mat.densityRange[0]!);
      expect(mat.densityKgM3, `${id}: densityKgM3 in range`).toBeLessThanOrEqual(mat.densityRange[1]!);
      expect(mat.densityRange[0], `${id}: range is positive`).toBeGreaterThan(0);
    }
  });
});
