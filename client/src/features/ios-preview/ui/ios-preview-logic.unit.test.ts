// @vitest-environment jsdom
import { Effect } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import { IosPreviewLogic } from "./ios-preview-logic";

it("shows and reports a failed export", async () => {
  const error = new Error("The bridge is not running");
  const captureError = vi.fn();
  const logic = new IosPreviewLogic({
    errorHandling: { captureError },
    initialInputs: {
      iosExport: { requestExport: () => Effect.fail(error) },
      window,
      document,
      previewDeviceSetterKey: "setPreviewDevice",
      exportEndpoint: "http://127.0.0.1:4100/export",
      exportTimeoutMs: 1_000,
      getIframeRenderWidth: () => 390,
    },
  });
  onTestFinished(() => logic.cleanup());
  await logic.initialize();

  await logic.handleDownloadPreview();

  expect(logic.state).toMatchObject({
    downloadState: "error",
    downloadError: "The bridge is not running",
  });
  expect(captureError).toHaveBeenCalledExactlyOnceWith(error, {
    context: "Export iOS preview",
    errorClass: "yellow",
  });
});
