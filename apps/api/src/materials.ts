import type { MaterialEstimate } from "./types.js";

/**
 * Versioned material library. `fraction` / `region` / `confidence` are per-asset
 * and added at inference time; the library only supplies the canonical physical
 * properties. Density is the VLM classification's output, never invented by the VLM.
 */
export const MATERIAL_LIBRARY: Record<
  string,
  Omit<MaterialEstimate, "fraction" | "region" | "confidence">
> = {
  "ceramic.glazed": {
    id: "ceramic.glazed", name: "glazed ceramic", color: "#b8ff28",
    densityKgM3: 2400, densityRange: [2200, 2600], construction: "shell", thicknessM: 0.004,
  },
  "ceramic.unfired": {
    id: "ceramic.unfired", name: "earthenware ceramic", color: "#d7b98a",
    densityKgM3: 1900, densityRange: [1700, 2100], construction: "shell", thicknessM: 0.005,
  },
  "plastic.matte": {
    id: "plastic.matte", name: "matte plastic", color: "#39ddff",
    densityKgM3: 1050, densityRange: [900, 1250], construction: "solid",
  },
  "plastic.hard": {
    id: "plastic.hard", name: "hard plastic (ABS)", color: "#48c6ff",
    densityKgM3: 1100, densityRange: [1040, 1210], construction: "solid",
  },
  "rubber.general": {
    id: "rubber.general", name: "rubber", color: "#ff7a45",
    densityKgM3: 1100, densityRange: [950, 1250], construction: "solid",
  },
  "wood.generic": {
    id: "wood.generic", name: "wood", color: "#f3bd58",
    densityKgM3: 650, densityRange: [450, 850], construction: "solid",
  },
  "wood.hard": {
    id: "wood.hard", name: "hardwood", color: "#e09b3d",
    densityKgM3: 750, densityRange: [600, 900], construction: "solid",
  },
  "glass.clear": {
    id: "glass.clear", name: "clear glass", color: "#9fd7ff",
    densityKgM3: 2500, densityRange: [2400, 2600], construction: "shell", thicknessM: 0.003,
  },
  "metal.steel": {
    id: "metal.steel", name: "steel", color: "#a5b4c2",
    densityKgM3: 7850, densityRange: [7700, 8050], construction: "solid",
  },
  "metal.aluminum": {
    id: "metal.aluminum", name: "aluminium", color: "#c2ccd4",
    densityKgM3: 2700, densityRange: [2650, 2750], construction: "solid",
  },
  "fruit.apple": {
    id: "fruit.apple", name: "apple fruit", color: "#ff4f4f",
    densityKgM3: 950, densityRange: [850, 1050], construction: "solid",
  },
  "fruit.citrus": {
    id: "fruit.citrus", name: "citrus fruit", color: "#ffb347",
    densityKgM3: 890, densityRange: [800, 980], construction: "shell", thicknessM: 0.006,
  },
  "cloth.fabric": {
    id: "cloth.fabric", name: "fabric", color: "#d4b6ff",
    densityKgM3: 400, densityRange: [300, 600], construction: "solid",
  },
  "concrete": {
    id: "concrete", name: "concrete", color: "#9b9b9b",
    densityKgM3: 2400, densityRange: [2200, 2500], construction: "solid",
  },
  "stone.generic": {
    id: "stone.generic", name: "stone", color: "#b7b0a6",
    densityKgM3: 2500, densityRange: [2300, 2800], construction: "solid",
  },
  "cardboard": {
    id: "cardboard", name: "cardboard", color: "#c89b5f",
    densityKgM3: 700, densityRange: [600, 800], construction: "shell", thicknessM: 0.004,
  },
};

/**
 * Contact-property defaults per material family (friction is a contact-pair
 * property; these are the asset-side nominal values combined with the counter
 * material at export time). Restitution ranges follow common engineering tables.
 */
export const CONTACT_DEFAULTS: Record<string, { staticFriction: number; dynamicFriction: number; restitution: number }> = {
  "ceramic.glazed": { staticFriction: 0.48, dynamicFriction: 0.4, restitution: 0.15 },
  "ceramic.unfired": { staticFriction: 0.55, dynamicFriction: 0.45, restitution: 0.2 },
  "plastic.matte": { staticFriction: 0.45, dynamicFriction: 0.35, restitution: 0.25 },
  "plastic.hard": { staticFriction: 0.5, dynamicFriction: 0.4, restitution: 0.3 },
  "rubber.general": { staticFriction: 1.0, dynamicFriction: 0.85, restitution: 0.5 },
  "wood.generic": { staticFriction: 0.5, dynamicFriction: 0.4, restitution: 0.2 },
  "wood.hard": { staticFriction: 0.55, dynamicFriction: 0.45, restitution: 0.25 },
  "glass.clear": { staticFriction: 0.4, dynamicFriction: 0.3, restitution: 0.4 },
  "metal.steel": { staticFriction: 0.6, dynamicFriction: 0.45, restitution: 0.5 },
  "metal.aluminum": { staticFriction: 0.55, dynamicFriction: 0.4, restitution: 0.45 },
  "fruit.apple": { staticFriction: 0.5, dynamicFriction: 0.4, restitution: 0.15 },
  "fruit.citrus": { staticFriction: 0.5, dynamicFriction: 0.4, restitution: 0.15 },
  "cloth.fabric": { staticFriction: 0.7, dynamicFriction: 0.6, restitution: 0.05 },
  "concrete": { staticFriction: 0.65, dynamicFriction: 0.55, restitution: 0.1 },
  "stone.generic": { staticFriction: 0.6, dynamicFriction: 0.5, restitution: 0.15 },
  "cardboard": { staticFriction: 0.55, dynamicFriction: 0.45, restitution: 0.2 },
};

export const DEFAULT_CONTACT = { staticFriction: 0.5, dynamicFriction: 0.4, restitution: 0.2 };
export const TORSIONAL_FRICTION = 0.005;
export const ROLLING_FRICTION = 0.0001;

/** Counter material used for friction combination in the demo. */
export const GROUND_MATERIAL = "concrete.default";
