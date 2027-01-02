// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { PageToolsErrorBoundary } from "./page-tools-error-boundary";

it("says that the page tools stopped and shows them again after Retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  const failure = new Error("The page changed");
  let isBroken = true;
  const Tools = () => {
    if (isBroken) throw failure;
    return <p>Page tools</p>;
  };
  const report = vi.fn();

  await act(async () =>
    root.render(
      <PageToolsErrorBoundary onRuntimeError={report}>
        <Tools />
      </PageToolsErrorBoundary>,
    ),
  );
  expect(container.querySelector("[role=alert]")?.textContent).toContain(
    "The page tools stopped working.",
  );
  expect(report).toHaveBeenCalledExactlyOnceWith(failure);

  isBroken = false;
  await act(async () => container.querySelector("button")?.click());
  expect(container.textContent).toBe("Page tools");
  expect(report).toHaveBeenCalledOnce();
});
