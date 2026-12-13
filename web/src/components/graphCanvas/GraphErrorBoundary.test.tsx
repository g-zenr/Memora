import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GraphErrorBoundary } from "./GraphErrorBoundary.js";

function ThrowingRenderer(): never {
  throw new Error("WebGL context creation failed");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GraphErrorBoundary (fix c)", () => {
  it("renders the fallback instead of blanking when the renderer throws", () => {
    // React logs caught render errors; silence that expected noise here.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(
      <div>
        <GraphErrorBoundary fallback={<p data-testid="renderer-fallback">renderer unavailable</p>}>
          <ThrowingRenderer />
        </GraphErrorBoundary>
        <button type="button">Controls still work</button>
      </div>,
    );
    expect(screen.getByTestId("renderer-fallback").textContent).toBe("renderer unavailable");
    expect(screen.getByRole("button", { name: "Controls still work" })).toBeTruthy();
  });

  it("renders children when nothing throws", () => {
    render(
      <GraphErrorBoundary fallback={<p>fallback</p>}>
        <p>graph</p>
      </GraphErrorBoundary>,
    );
    expect(screen.getByText("graph")).toBeTruthy();
    expect(screen.queryByText("fallback")).toBeNull();
  });
});
