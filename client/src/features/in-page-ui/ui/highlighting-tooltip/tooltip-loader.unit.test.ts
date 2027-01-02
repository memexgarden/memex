// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearDocument,
  createTooltip,
  holdActions,
  mouseUp,
  openWithSelection,
  selectText,
} from "./test-highlighting-tooltip";

type Tooltip = ReturnType<typeof createTooltip>;

const highlightedTexts = ({ highlightAnchoring }: Tooltip) =>
  highlightAnchoring.addHighlight.mock.calls.map(([range]) => range.toString());

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function showToolbar({ logic }: Tooltip) {
  const toolbar = document.createElement("div");
  document.body.append(toolbar);
  logic.setTooltipContainerRef(toolbar);
}

const press = { shiftKey: false };

describe("presses before Memex is ready", () => {
  beforeEach(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    clearDocument();
  });

  it("searches for the text of the press, also when other text is selected after it", async () => {
    const actions = holdActions();
    const tooltip = createTooltip();
    await openWithSelection(tooltip);
    const searching = tooltip.logic.openSearchWithSelection();
    selectText("Other words");
    mouseUp();
    actions.finish();
    await searching;
    expect(tooltip.eventsOfType("sidebarOpen")).toMatchObject([
      { tab: "search", searchQuery: "Selected words" },
    ]);
    expect(document.getSelection()!.toString()).toBe("Other words");
    expect(tooltip.logic.state.isOpen).toBe(true);
  });

  it("runs both presses on two texts", async () => {
    const actions = holdActions();
    const tooltip = createTooltip();
    await openWithSelection(tooltip);
    tooltip.logic.pressToolbarAction("highlight", press);
    selectText("Other words");
    mouseUp();
    tooltip.logic.pressToolbarAction("highlight", press);
    actions.finish();
    await vi.waitFor(() =>
      expect(highlightedTexts(tooltip).toSorted()).toEqual([
        "Other words",
        "Selected words",
      ]),
    );
  });

  it("shows a failed load in the toolbar, and runs the press once after the retry", async () => {
    const actions = holdActions();
    const tooltip = createTooltip();
    const { logic } = tooltip;
    await openWithSelection(tooltip);
    showToolbar(tooltip);
    logic.pressToolbarAction("highlight", press);
    actions.fail();
    await vi.waitFor(() => expect(logic.state.toolsError).not.toBeNull());
    expect(tooltip.eventsOfType("showError")).toEqual([]);
    expect(tooltip.errorEvents.emitDetached).toHaveBeenCalledOnce();

    logic.retryLoad();
    actions.finish();
    await vi.waitFor(() =>
      expect(highlightedTexts(tooltip)).toEqual(["Selected words"]),
    );
    expect(logic.state.toolsError).toBeNull();
  });

  it("drops the failed press when the person closes the toolbar, and loads again for the next", async () => {
    const actions = holdActions();
    const tooltip = createTooltip();
    const { logic } = tooltip;
    await openWithSelection(tooltip);
    showToolbar(tooltip);
    logic.pressToolbarAction("highlight", press);
    actions.fail();
    await vi.waitFor(() => expect(logic.state.toolsError).not.toBeNull());
    logic.closeTooltipByEscape();
    await vi.waitFor(() => expect(logic.state.waitingActions).toEqual([]));
    expect(logic.state.toolsError).toBeNull();

    mouseUp();
    logic.pressToolbarAction("highlight", press);
    actions.finish();
    await vi.waitFor(() =>
      expect(highlightedTexts(tooltip)).toEqual(["Selected words"]),
    );
  });

  it("tells a person without a toolbar that the load failed", async () => {
    const actions = holdActions();
    const tooltip = createTooltip();
    await openWithSelection(tooltip);
    void tooltip.logic.createHighlight();
    actions.fail();
    await vi.waitFor(() =>
      expect(tooltip.eventsOfType("showError")).toMatchObject([
        { message: "Memex could not load this. Please try again." },
      ]),
    );
    expect(tooltip.logic.state.waitingActions).toEqual([]);
  });

  it("opens the menu that was pressed first, and keeps it open for its code", async () => {
    const actions = holdActions();
    const tooltip = createTooltip();
    await openWithSelection(tooltip);
    tooltip.logic.toggleMoreMenu();
    expect(tooltip.logic.state).toMatchObject({
      isMoreMenuOpen: true,
      areToolsLoaded: false,
    });
    actions.finish();
    await vi.waitFor(() =>
      expect(tooltip.logic.state).toMatchObject({
        isMoreMenuOpen: true,
        areToolsLoaded: true,
      }),
    );
  });

  it("does not replace a button while the person uses it", async () => {
    const actions = holdActions();
    const tooltip = createTooltip();
    const { logic } = tooltip;
    await openWithSelection(tooltip);
    const button = document.createElement("button");
    const toolbar = document.createElement("div");
    toolbar.append(button);
    document.body.append(toolbar);
    logic.setTooltipContainerRef(toolbar);
    button.focus();
    actions.finish();
    await vi.waitFor(() => expect(logic.state.areToolsLoaded).toBe(true));
    expect(logic.state.areHintsShown).toBe(false);
    button.blur();
    logic.handleToolbarLeft({ currentTarget: toolbar, relatedTarget: null });
    expect(logic.state.areHintsShown).toBe(true);
  });
});

describe("a page that still loads", () => {
  afterEach(() => clearDocument());

  async function openOnLoadingPage() {
    const tooltip = createTooltip();
    tooltip.updateGlobalState({
      pageReadyForStorageOps: false,
      csLoadState: "running",
    });
    await openWithSelection(tooltip);
    expect(tooltip.logic.state.isOpen).toBe(true);
    return tooltip;
  }

  it("shows the toolbar and highlights once the page is known", async () => {
    const tooltip = await openOnLoadingPage();
    tooltip.logic.pressToolbarAction("highlight", press);
    await settle();
    expect(highlightedTexts(tooltip)).toEqual([]);
    tooltip.updateGlobalState({
      pageReadyForStorageOps: true,
      csLoadState: "success",
    });
    await vi.waitFor(() =>
      expect(highlightedTexts(tooltip)).toEqual(["Selected words"]),
    );
  });

  it("keeps a toolbar closed that the person dismissed before the page is known", async () => {
    const tooltip = await openOnLoadingPage();
    tooltip.logic.closeTooltipByEscape();
    tooltip.updateGlobalState({
      pageReadyForStorageOps: true,
      csLoadState: "success",
    });
    expect(tooltip.logic.state.isOpen).toBe(false);
  });

  it("opens once for text from before it started, and tells that it listens after that", async () => {
    const tooltip = createTooltip();
    tooltip.updateGlobalState({
      pageReadyForStorageOps: false,
      csLoadState: "running",
    });
    selectText("Selected words");
    const isOpenWhenListening = vi.fn(() => tooltip.logic.state.isOpen);
    tooltip.logic.receiveInputs({
      ...tooltip.deps.initialInputs,
      onListening: isOpenWhenListening,
    } as never);
    await tooltip.logic.initialize();
    expect(isOpenWhenListening).toHaveReturnedWith(true);
    tooltip.logic.closeTooltipByEscape();
    tooltip.updateGlobalState({ csLoadState: "success" });
    tooltip.updateGlobalState({ pageReadyForStorageOps: true });
    expect(tooltip.logic.state.isOpen).toBe(false);
  });

  it("tells the person when the page did not load", async () => {
    const tooltip = await openOnLoadingPage();
    tooltip.logic.pressToolbarAction("highlight", press);
    tooltip.updateGlobalState({ csLoadState: "error" });
    await vi.waitFor(() =>
      expect(tooltip.eventsOfType("showError")).toHaveLength(1),
    );
    expect(highlightedTexts(tooltip)).toEqual([]);
  });

  it("does not highlight on the page that opened after the press", async () => {
    const tooltip = await openOnLoadingPage();
    tooltip.logic.pressToolbarAction("highlight", press);
    document.body.replaceChildren();
    tooltip.updateGlobalState({
      pageReadyForStorageOps: true,
      csLoadState: "success",
    });
    await vi.waitFor(() =>
      expect(tooltip.logic.state.waitingActions).toEqual([]),
    );
    expect(highlightedTexts(tooltip)).toEqual([]);
  });

  it("gives a note to the sidebar when the sidebar listens", async () => {
    const tooltip = createTooltip({ isSidebarReady: false });
    await openWithSelection(tooltip);
    tooltip.logic.pressToolbarAction("note", press);
    tooltip.logic.pressToolbarAction("ask", press);
    await settle();
    expect(tooltip.logic.state.waitingActions).toEqual(["note", "ask"]);
    tooltip.logic.receiveInputs({
      ...tooltip.deps.initialInputs,
      isSidebarReady: true,
    } as never);
    await vi.waitFor(() => {
      expect(
        tooltip.eventsOfType("selectorReferenceAddRequested"),
      ).toHaveLength(1);
      expect(tooltip.eventsOfType("sidebarOpen")).toHaveLength(1);
    });
  });

  it("tells the person that a search cannot open after a failed account load", async () => {
    const tooltip = createTooltip({ isSidebarReady: false });
    await openWithSelection(tooltip);
    const searching = tooltip.logic.openSearchWithSelection();
    await settle();
    expect(tooltip.eventsOfType("showError")).toEqual([]);
    tooltip.updateGlobalState({ loadState: "error" });
    await searching;
    expect(tooltip.eventsOfType("showError")).toHaveLength(1);
    expect(tooltip.eventsOfType("sidebarOpen")).toEqual([]);
    expect(document.getSelection()!.toString()).toBe("Selected words");
  });

  it("tells the sidebar in order what changed before it listened", async () => {
    const tooltip = createTooltip({ isSidebarReady: false });
    await openWithSelection(tooltip);
    tooltip.logic.toggleAutoHighlightMode();
    tooltip.logic.toggleAutoHighlightMode();
    tooltip.logic.openSettings();
    await settle();
    expect(tooltip.eventsOfType("autoHighlightModeChanged")).toEqual([]);
    expect(tooltip.eventsOfType("sidebarOpen")).toEqual([]);
    tooltip.logic.receiveInputs({
      ...tooltip.deps.initialInputs,
      isSidebarReady: true,
    } as never);
    await vi.waitFor(() =>
      expect(tooltip.eventsOfType("sidebarOpen")).toHaveLength(1),
    );
    expect(tooltip.eventsOfType("autoHighlightModeChanged")).toMatchObject([
      { isActive: true },
      { isActive: false },
    ]);
  });
});
