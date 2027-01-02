// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApp } from "@/features/core/tests/index.js";
import { FrontendAppProvider } from "@/features/core/ui/frontend-app-context";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import { editorUICapabilities } from "@/features/core/live/ui/editor-ui-capabilities";
import { ExtUIContext } from "@/features/core/live/ui/context-provider";
import { setupGlobalUILogicTest } from "@/features/global-ui-state/ui/test-fixtures/global-ui-harness";
import {
  lazyResultCardActionMenu,
  lazyResultCardTemplateEditor,
} from "@/features/core/live/ui/lazy-ui-modules";
import { isObsidianHostedDashboard } from "@/features/obsidian/utils/hosted-dashboard";
import { ThemeProvider } from "@/features/ui-theme/ui/provider";
import { ResultCard } from "./result-card";
import { testCardRuntime } from "./test-render-markup";
import { video } from "./test-result-card-shell";

const app = createApp({
  fetch: () => Promise.reject(new Error("These tests send no requests")),
});

beforeEach(async () => {
  // The test DOM has no animations and no method that lists them.
  Element.prototype.getAnimations = () => [];
  await lazyResultCardActionMenu.load();
  await lazyResultCardTemplateEditor.load();
});

afterEach(cleanup);

/** A whole mouse click. The menu closes on a press that it takes as outside. */
async function clickWithMouse(element: Element) {
  const mouse = { pointerType: "mouse", button: 0, detail: 1 };
  await act(async () => {
    fireEvent.pointerDown(element, mouse);
    fireEvent.mouseDown(element, mouse);
  });
  await act(async () => {
    // A browser sends no click when the element left the page during the press.
    if (!element.isConnected) return;
    fireEvent.pointerUp(element, mouse);
    fireEvent.mouseUp(element, mouse);
    fireEvent.click(element, mouse);
  });
}

it("opens the template editor when the mouse clicks Edit copy template", async () => {
  const { globalLogic } = await setupGlobalUILogicTest();
  const onDelete = vi.fn();
  const runtime = {
    ...testCardRuntime,
    globalLogic,
    services: { runtimeConfig: { isEmulator: false } },
    uiCapabilities: {
      ...testCardRuntime.uiCapabilities,
      browserDeviceInfo: editorUICapabilities.browserDeviceInfo,
      obsidian: { isObsidianHostedDashboard },
    },
  } as unknown as ExtUIContextType;
  render(
    <FrontendAppProvider app={app}>
      <ThemeProvider theme="light">
        <OverlayEnvironmentProvider anchor={document.body}>
          <ExtUIContext.Provider value={runtime}>
            <ResultCard
              entity={video}
              onClick={vi.fn()}
              shrinkMeasurementKey="video"
              onDelete={onDelete}
            >
              Text of the card
            </ResultCard>
          </ExtUIContext.Provider>
        </OverlayEnvironmentProvider>
      </ThemeProvider>
    </FrontendAppProvider>,
  );
  const card = screen.getByRole("article");
  await act(async () => {
    fireEvent.pointerEnter(card, { pointerType: "mouse" });
    fireEvent.mouseEnter(card);
    fireEvent.mouseOver(card);
  });
  const actions = screen.getByRole("button", { name: /^Actions for/ });
  await act(async () => {
    fireEvent.pointerEnter(actions);
    fireEvent.mouseEnter(actions);
  });
  await clickWithMouse(actions);
  await clickWithMouse(
    await screen.findByRole("menuitem", {
      name: "Edit copy template",
      hidden: true,
    }),
  );

  expect(
    await screen.findByRole("dialog", { name: "Edit result template" }),
  ).toBeDefined();
  expect(screen.queryByRole("menu")).toBeNull();
  expect(onDelete).not.toHaveBeenCalled();
});
