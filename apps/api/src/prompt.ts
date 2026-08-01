export const PROMPT_APPEND =
  "Consistent multi-view reference of a single isolated object: {object}. " +
  "Keep exactly the same shape, proportions, parts, and surface pattern in every view. " +
  "Show the complete upright object, centered, with no cropping or occlusion. " +
  "Simple coherent geometry, no duplicate parts, no floating fragments, no pedestal, " +
  "no platform, and no ground or background geometry. Painted or printed decoration " +
  "must remain a flat surface texture rather than raised geometry.";

export function appendPrompt(originalPrompt: string, objectName = originalPrompt): string {
  const cleanPrompt = originalPrompt.trim();
  const cleanObject = objectName.trim();
  if (!cleanPrompt || !cleanObject) throw new Error("Prompt and object name must not be empty");
  const constraints = PROMPT_APPEND.replace("{object}", cleanObject);
  return `${cleanPrompt}, ${constraints}`;
}
