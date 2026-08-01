import {describe, expect, it} from "vitest";
import {appendPrompt} from "./prompt.js";
describe("appendPrompt", () => {
  it("preserves the original prompt and appends deterministic constraints", () => {
    const result = appendPrompt("white ceramic mug");
    expect(result.startsWith("white ceramic mug,")).toBe(true);
    expect(result).toContain("single isolated object: white ceramic mug");
  });
});
