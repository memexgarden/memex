import { expect, it } from "vitest";
import { ClipboardService } from "@/features/ui-environment/services/clipboard-service";
import { selectText } from "./test-highlighting-tooltip";
import { setupTooltipApp } from "./test-tooltip-app";

// From the reported Wikipedia article, "Twisted Christian".
const QUOTE = "meme, and it parodies";

it("starts copying during the tap and leaves a newer selection alone", async () => {
  const { tooltip, uiServices } = await setupTooltipApp();
  const permission = Promise.withResolvers<void>();
  let copied: string | undefined;
  uiServices.clipboard = new ClipboardService({
    clipboard: {
      write: window.navigator.clipboard.write.bind(window.navigator.clipboard),
      writeText: async (text) => {
        copied = text;
        await permission.promise;
      },
    },
  });
  selectText(QUOTE);
  const saving = tooltip.copySelection();
  expect(copied).toBe(QUOTE);
  expect(tooltip.state.copySelectionState).toBe("running");

  selectText("South Park");
  permission.resolve();
  await saving;
  expect(tooltip.state.copySelectionState).toBe("success");
  expect(document.getSelection()?.toString()).toBe("South Park");
}, 30_000);

it("preserves the selection and reports a refused clipboard write", async () => {
  const { tooltip, uiServices, errors } = await setupTooltipApp();
  uiServices.clipboard = new ClipboardService({});
  selectText(QUOTE);
  await tooltip.copySelection();

  expect(tooltip.state.copySelectionState).toBe("error");
  expect(document.getSelection()?.toString()).toBe(QUOTE);
  expect(errors).toContain("Could not copy the selected text.");
}, 30_000);

it("records a refused clipboard write after the selection toolbar disconnects", async () => {
  const { tooltip, uiServices, errors, capturedContexts } =
    await setupTooltipApp();
  const permission = Promise.withResolvers<void>();
  uiServices.clipboard = new ClipboardService({
    clipboard: {
      write: window.navigator.clipboard.write.bind(window.navigator.clipboard),
      writeText: () => permission.promise,
    },
  });
  selectText(QUOTE);
  const saving = tooltip.copySelection();
  await tooltip.cleanup();
  permission.reject(new Error("Clipboard permission denied"));
  await saving;
  expect(capturedContexts()).toContain("highlighting-tooltip:copy");
  expect(errors).not.toContain("Could not copy the selected text.");
}, 30_000);
