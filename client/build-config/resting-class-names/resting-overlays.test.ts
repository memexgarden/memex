// @vitest-environment happy-dom
import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
import { SelectionToolbar } from "@/features/in-page-ui/ui/highlighting-tooltip/selection-toolbar";
import { mountPdfOpenPrompt } from "../../touchpoints/extension/content-script-pdf-prompt";
import {
  countMergedClassNames,
  expectNoClassTables,
  forgetClassNames,
} from "./test-class-names";

vi.mock(
  "@/features/core/ui/coss/lib/utils",
  () => import("./test-class-names"),
);
// The build makes these styles.
vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

beforeEach(forgetClassNames);
afterEach(cleanup);

it("knows every look of the toolbar for selected text", () => {
  for (const kind of ["text", "pdf-image", "drawing", "highlight"] as const) {
    for (const loadError of [null, "error"]) {
      render(
        createElement(SelectionToolbar, {
          kind,
          canDelete: true,
          color: "yellow",
          isColorPickerOpen: false,
          waiting: [],
          loadError,
          onRetry: () => {},
          onAction: () => {},
          onColor: () => {},
          onMore: () => {},
          colorButtonRef: null,
          moreButtonRef: null,
        }),
      );
    }
  }
  expect(countMergedClassNames()).toBeGreaterThan(0);
  expectNoClassTables();
});

it("knows the button that opens a PDF", async () => {
  vi.stubGlobal("chrome", {
    runtime: { id: "memex", getURL: (file: string) => file },
    storage: {
      local: { get: async () => ({}) },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  });
  const controller = new AbortController();
  const reportError = vi.fn();
  await act(() =>
    mountPdfOpenPrompt({
      pdfUrl: "https://example.com/paper.pdf",
      logger: new ConsoleLoggerService({ minLevel: "error" }),
      reportError,
      signal: controller.signal,
    }),
  );
  expect(
    document
      .getElementById("memex-pdf-open-prompt-host")
      ?.shadowRoot?.querySelector("button"),
  ).toBeTruthy();
  expect(reportError).not.toHaveBeenCalled();
  expect(countMergedClassNames()).toBeGreaterThan(0);
  expectNoClassTables();
  act(() => controller.abort());
  vi.unstubAllGlobals();
});
