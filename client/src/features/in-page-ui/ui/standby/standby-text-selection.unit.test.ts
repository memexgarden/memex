import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  getNotice,
  pressNotice,
  selectText,
  sendKey,
  settle,
  setupIdlePage,
  setupStandbyPage,
} from "./test-standby-page";

const HIGHLIGHT = { button: "highlight", shiftKey: false } as const;
const PRESSED = {
  type: "standbyToolbarPressed",
  press: HIGHLIGHT,
  origin: { range: expect.anything(), userId: expect.any(String) },
};
const ESCAPE = { code: "Escape", key: "Escape" };

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function deselect(): void {
  window.getSelection()?.removeAllRanges();
  document.dispatchEvent(new Event("selectionchange"));
}

async function selectWithToolbar() {
  const page = await setupIdlePage();
  selectText();
  await vi.waitFor(() => expect(page.toolbar.show).toHaveBeenCalled());
  return page;
}

it("shows the toolbar before the UI loads, which waits until the selection rests", async () => {
  const { starts } = await selectWithToolbar();
  expect(starts).toHaveLength(0);
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("loads the UI only after the person let go, on a page that stops the mouseup", async () => {
  const { starts, toolbar } = await setupIdlePage();
  window.dispatchEvent(new Event("pointerdown"));
  selectText();
  await settle();
  expect(toolbar.show).toHaveBeenCalled();
  expect(starts).toHaveLength(0);
  window.dispatchEvent(new Event("pointerup"));
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("does not load the UI between two keys of a person who still selects", async () => {
  const { starts } = await selectWithToolbar();
  for (let count = 0; count < 4; count += 1) {
    await pause(100);
    sendKey("keydown", { key: "ArrowRight", shiftKey: true });
  }
  expect(starts).toHaveLength(0);
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("hides the toolbar and loads nothing for a selection that is gone at once", async () => {
  const { starts, toolbar } = await selectWithToolbar();
  deselect();
  expect(toolbar.hide).toHaveBeenCalled();
  await settle();
  expect(starts).toHaveLength(0);
});

it("follows text that was selected before the background answered", async () => {
  const { starts, toolbar } = await setupStandbyPage();
  selectText();
  expect(toolbar.show).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(toolbar.show).toHaveBeenCalled());
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("ignores a selection when the tooltip is off", async () => {
  const { createToolbar, starts } = await setupIdlePage({
    prepare: ({ changeInPageUi }) =>
      changeInPageUi("highlightTooltip", { config: { enabled: false } }),
  });
  selectText();
  await settle();
  expect(createToolbar).not.toHaveBeenCalled();
  expect(starts).toHaveLength(0);
});

it("ignores a selection while an editor has the focus", async () => {
  const { createToolbar, starts } = await setupIdlePage();
  const editor = document.createElement("textarea");
  document.body.append(editor);
  editor.focus();
  selectText();
  await settle();
  expect(createToolbar).not.toHaveBeenCalled();
  expect(starts).toHaveLength(0);
});

describe("Escape", () => {
  it("keeps the toolbar closed, also the one of the UI", async () => {
    const { received, starts, showUi, toolbar } = await selectWithToolbar();
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    const key = sendKey("keydown", ESCAPE);
    expect(toolbar.hide).toHaveBeenCalled();
    showUi();
    expect(received).toEqual([{ type: "standbyInputReplayed", key }]);
  });

  it("does not close the toolbar of text that is selected after it", async () => {
    const { received, starts, showUi } = await selectWithToolbar();
    sendKey("keydown", ESCAPE);
    selectText("Other words");
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    showUi();
    expect(received).toEqual([]);
  });

  it("with Shift keeps the toolbar off for the session", async () => {
    const page = await selectWithToolbar();
    sendKey("keydown", { ...ESCAPE, shiftKey: true });
    page.toolbar.show.mockClear();
    selectText("Other words");
    await settle();
    expect(page.toolbar.show).not.toHaveBeenCalled();
    expect(page.starts).toHaveLength(0);
    sendKey("keydown", { code: "Tab", key: "Tab" });
    page.showUi();
    expect(page.received).toContainEqual({ type: "standbyToolbarTurnedOff" });
  });
});

describe("a press on the toolbar", () => {
  it("loads the UI at once, and reaches it once with its text", async () => {
    const page = await selectWithToolbar();
    page.pressToolbar(HIGHLIGHT);
    expect(page.starts).toHaveLength(1);
    expect(page.toolbar.showWaiting).toHaveBeenCalledWith("highlight");
    selectText("Other words");
    page.showToolbar();
    expect(page.received).toEqual([PRESSED]);
    const [event] = page.received as { origin?: { range?: Range } }[];
    expect(event.origin?.range?.toString()).toBe("Hypertext is text");
    page.showUi();
    expect(page.received).toHaveLength(1);
  });

  it("still runs when it ends after the toolbar of the UI came", async () => {
    const page = await selectWithToolbar();
    await vi.waitFor(() => expect(page.starts).toHaveLength(1));
    page.toolbar.getFocusedButton.mockReturnValue(2);
    page.showToolbar();
    expect(page.starts[0].handoff.handleToolbarShown()).toBe(2);
    expect(page.toolbar.remove).toHaveBeenCalledOnce();
    page.pressToolbar(HIGHLIGHT);
    expect(page.received).toEqual([PRESSED]);
  });

  it("gives the account of the press, also when another one signs in", async () => {
    const page = await selectWithToolbar();
    page.pressToolbar(HIGHLIGHT);
    await page.modules.auth.events.emit({
      type: "authStateChanged",
      user: page.secondUser,
      hasAuthSession: true,
    });
    page.pressToolbar({ ...HIGHLIGHT, button: "note" });
    page.showToolbar();
    expect(page.received).toMatchObject([
      { origin: { userId: page.firstUser.id } },
      { origin: { userId: page.secondUser.id } },
    ]);
  });
});

it("ignores a late placement from a failed start after the next UI is ready", async () => {
  const page = await selectWithToolbar();
  await vi.waitFor(() => expect(page.starts).toHaveLength(1));
  page.starts[0].fail(new Error("Failed to load the UI"));
  await vi.waitFor(() => expect(getNotice()).not.toBeNull());
  pressNotice("Try again");
  page.toolbar.show.mockClear();
  selectText("Other words");
  await vi.waitFor(() => expect(page.toolbar.show).toHaveBeenCalled());
  page.toolbar.getFocusedButton.mockReturnValue(2);
  page.showToolbar();
  page.showUi();
  expect(page.starts[0].handoff.handleToolbarShown()).toBeNull();
  expect(page.starts[1].handoff.handleToolbarShown()).toBe(2);
});

it("tells that the toolbar did not load, and loads only it again", async () => {
  const load = vi
    .fn(async () => {})
    .mockRejectedValueOnce(new Error("Failed to fetch"));
  const { reports, starts, toolbar } = await setupIdlePage({
    loadToolbar: load,
  });
  selectText();
  await vi.waitFor(() => expect(getNotice()).not.toBeNull());
  await settle();
  // The in-page UI does not come in its place.
  expect(starts).toHaveLength(0);
  expect(reports).toHaveLength(1);
  pressNotice("Try again");
  await vi.waitFor(() => expect(toolbar.show).toHaveBeenCalledOnce());
  expect(load).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("shows no failure for text that is not selected any more", async () => {
  const { promise, reject } = Promise.withResolvers<void>();
  await setupIdlePage({ loadToolbar: () => promise });
  selectText();
  deselect();
  reject(new Error("Failed to fetch"));
  await settle();
  expect(getNotice()).toBeNull();
});

it("removes a toolbar load-error notice when the text is deselected", async () => {
  await setupIdlePage({
    loadToolbar: () => Promise.reject(new Error("Failed to fetch")),
  });
  selectText();
  await vi.waitFor(() => expect(getNotice()).not.toBeNull());
  deselect();
  expect(getNotice()).toBeNull();
});

describe("the first press", () => {
  /** A press at a place where the browser finds this node. */
  async function pressOn(html: string, selector: string, clientX: number) {
    const page = await setupIdlePage();
    const content = document.createElement("div");
    content.innerHTML = html;
    document.body.append(content);
    const offsetNode = content.querySelector(selector)?.firstChild;
    Object.assign(document, {
      caretPositionFromPoint: () => offsetNode && { offsetNode, offset: 1 },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(document, "caretPositionFromPoint");
    });
    // The letters are at 100, 100.
    vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([
      new DOMRect(100, 100, 20, 10),
    ] as unknown as DOMRectList);
    window.dispatchEvent(
      Object.assign(new Event("pointerdown"), { clientX, clientY: 105 }),
    );
    content.dispatchEvent(new Event("selectstart", { bubbles: true }));
    return page;
  }

  it("loads the toolbar for a press on text, before anything is selected", async () => {
    const { createToolbar, toolbar } = await pressOn(
      "<p>Hypertext</p>",
      "p",
      110,
    );
    await vi.waitFor(() => expect(createToolbar).toHaveBeenCalledOnce());
    expect(toolbar.show).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty place beside the text", "<p>Hypertext</p>", "p", 400],
    ["an image", "<p><img alt='A map'></p>", "p", 110],
    ["a link", "<a href='/next'>Next</a>", "a", 110],
  ])("loads nothing for a press on %s", async (_place, html, selector, x) => {
    const { createToolbar } = await pressOn(html, selector, x);
    await settle();
    expect(createToolbar).not.toHaveBeenCalled();
  });
});
