import { describe, expect, it } from "vitest";
import { isWebGLAvailable } from "./webgl.js";

describe("isWebGLAvailable (fix c)", () => {
  it("returns a boolean without throwing (jsdom has no WebGL)", () => {
    expect(typeof isWebGLAvailable()).toBe("boolean");
  });
});
