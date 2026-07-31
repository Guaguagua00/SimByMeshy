export const PROMPT_APPEND =
  "Angled 3D view of one {object}, centered, no cropping, " +
  "no occlusion, isolated product photo, placed horizontally, " +
  "no surroundings, high-quality appearance, vivid colors, " +
  "on a plain clean surface, 3D style revealing multiple surfaces";

export function appendPrompt(originalPrompt: string, objectName = originalPrompt): string {
  const cleanPrompt = originalPrompt.trim();
  const cleanObject = objectName.trim();
  if (!cleanPrompt || !cleanObject) throw new Error("Prompt and object name must not be empty");
  const constraints = PROMPT_APPEND.replace("{object}", cleanObject);
  return `${cleanPrompt}, ${constraints}`;
}

