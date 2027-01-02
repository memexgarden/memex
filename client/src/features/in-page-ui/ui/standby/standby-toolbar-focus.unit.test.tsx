import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import { SelectionToolbar } from "../highlighting-tooltip/selection-toolbar";
import { createTooltip } from "../highlighting-tooltip/test-highlighting-tooltip";
import { StandbyToolbar } from "./standby-toolbar";
import { selectText, setupIdlePage } from "./test-standby-page";

vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

function showFullToolbar(): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => root.unmount());
  flushSync(() =>
    root.render(
      <SelectionToolbar
        kind="text"
        canDelete={false}
        color="yellow"
        isColorPickerOpen={false}
        waiting={[]}
        loadError={null}
        onRetry={() => {}}
        onAction={() => {}}
        onColor={() => {}}
        onMore={() => {}}
        colorButtonRef={null}
        moreButtonRef={null}
      />,
    ),
  );
  return container;
}

it("stays until the toolbar of the UI has its place, and passes on the focus of the keyboard", async () => {
  const { starts, showToolbar, showUi } = await setupIdlePage({
    buildToolbar: (look, onPress) =>
      new StandbyToolbar(document, look, onPress),
  });
  for (const name of ["Element", "ResizeObserver", "IntersectionObserver"]) {
    vi.stubGlobal(name, Reflect.get(window, name));
  }
  vi.stubGlobal("getComputedStyle", window.getComputedStyle.bind(window));
  // React still works for a moment after the last toolbar is gone.
  onTestFinished(() => new Promise((resolve) => setTimeout(resolve, 50)));
  Range.prototype.getClientRects = () =>
    [new DOMRect(10, 20, 30, 10)] as unknown as DOMRectList;
  selectText("Hypertext is text");
  await vi.waitFor(() => expect(starts).toHaveLength(1));

  const host = document.querySelector("#memex-in-page-standby-toolbar-host");
  const note = [...host!.shadowRoot!.querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Note",
  );
  note!.focus();
  expect(document.activeElement).toBe(host);

  // The lazy toolbar listens while its code loads. The sidebar can finish first.
  showToolbar();
  showUi();
  expect(host!.isConnected).toBe(true);
  expect(document.activeElement).toBe(host);

  const tooltip = createTooltip();
  onTestFinished(() => tooltip.logic.cleanup());
  tooltip.logic.receiveInputs({
    ...tooltip.deps.initialInputs,
    onToolbarShown: starts[0].handoff.handleToolbarShown,
  } as never);
  await tooltip.logic.initialize();
  document.dispatchEvent(new Event("mouseup"));
  expect(tooltip.logic.state.isOpen).toBe(true);
  expect(tooltip.logic.state.skipToolbarEnterAnimation).toBe(true);
  const toolbar = showFullToolbar();
  const finishRing = vi.fn();
  for (const button of toolbar.querySelectorAll("button")) {
    // The test page runs no transitions.
    button.getAnimations = () =>
      document.activeElement === button
        ? [{ finish: finishRing } as unknown as Animation]
        : [];
  }
  tooltip.logic.setTooltipContainerRef(toolbar);

  expect(tooltip.logic.state.tooltipFloatingStyles.position).toBeUndefined();
  expect(host!.isConnected).toBe(true);
  await vi.waitFor(() => expect(host!.isConnected).toBe(false));
  expect(tooltip.logic.state.tooltipFloatingStyles.position).toBeDefined();
  expect(document.activeElement?.tagName).toBe("BUTTON");
  expect(document.activeElement?.textContent).toBe("Note");
  expect(finishRing).toHaveBeenCalledOnce();
});
