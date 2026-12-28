import { describe, expect, it, onTestFinished, vi } from "vitest";
import { selectText, setupStandby } from "./test-in-page-standby";

const HIGHLIGHT = { button: "highlight", shiftKey: false } as const;
const PRESSED = {
  type: "standbyToolbarPressed",
  press: HIGHLIGHT,
  origin: { range: expect.anything(), userId: expect.any(String) },
};

async function setupUnsavedPage(options?: Parameters<typeof setupStandby>[0]) {
  const standby = await setupStandby(options);
  await vi.waitFor(() => expect(standby.logic.state.isPageUnsaved).toBe(true));
  await vi.waitFor(() => expect(standby.logic.state.settings).not.toBeNull());
  return standby;
}

const send = (type: string, target: EventTarget = document) =>
  target.dispatchEvent(new Event(type));

function select(text = "Hypertext is text"): void {
  selectText(text);
  send("selectionchange");
}

/** Longer than a selection has to rest before the rest of Memex loads. */
const rest = () => new Promise((resolve) => setTimeout(resolve, 400));

it("shows the toolbar before anything else of the UI loads", async () => {
  const { logic, starts, toolbar } = await setupUnsavedPage();
  select();
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
  expect(toolbar.show).toHaveBeenCalled();
  expect(starts).toHaveLength(0);
  await vi.waitFor(() => expect(starts).toHaveLength(1));
  expect(logic.state.isPersonWaiting).toBe(false);
});

it("loads the rest only after the person let go", async () => {
  const { starts } = await setupUnsavedPage();
  send("pointerdown", window);
  select();
  await rest();
  expect(starts).toHaveLength(0);
  send("pointerup", window);
  send("mouseup");
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("does not load the rest between two keys of a person who still selects", async () => {
  const { logic, starts } = await setupUnsavedPage();
  select();
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
  for (let count = 0; count < 4; count += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    send("keydown");
  }
  expect(starts).toHaveLength(0);
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("does not load the rest for a selection that is gone at once", async () => {
  const { logic, starts, toolbar } = await setupUnsavedPage();
  select();
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
  window.getSelection()?.removeAllRanges();
  send("selectionchange");
  expect(toolbar.hide).toHaveBeenCalled();
  expect(logic.state.isToolbarShown).toBe(false);
  await rest();
  expect(starts).toHaveLength(0);
});

it("keeps the toolbar closed after Escape", async () => {
  const { logic, received, starts, showUi } = await setupUnsavedPage();
  select();
  await vi.waitFor(() => expect(starts).toHaveLength(1));
  const escape = new KeyboardEvent("keydown", { key: "Escape" });
  window.dispatchEvent(escape);
  expect(logic.state.isToolbarShown).toBe(false);
  showUi();
  // It opens by itself for the text, and this closes it.
  expect(received).toEqual([{ type: "standbyInputReplayed", key: escape }]);
});

it("opens the toolbar for text that is selected after Escape", async () => {
  const { received, starts, showUi } = await setupUnsavedPage();
  select();
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  select();
  await vi.waitFor(() => expect(starts).toHaveLength(1));
  showUi();
  expect(received).toEqual([]);
});

it("gives a press to the UI once, after its toolbar opened", async () => {
  const standby = await setupUnsavedPage();
  const { logic, pressToolbar, received, starts, toolbar } = standby;
  select();
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
  pressToolbar(HIGHLIGHT);
  expect(starts).toHaveLength(1);
  expect(logic.state.isPersonWaiting).toBe(true);
  expect(toolbar.showWaiting).toHaveBeenCalledWith("highlight");
  standby.showToolbar();
  expect(received).toEqual([PRESSED]);
  standby.showUi();
  expect(received).toHaveLength(1);
});

it("keeps the text of a press when the person selects other text after it", async () => {
  const { logic, pressToolbar, received, showToolbar } =
    await setupUnsavedPage();
  select();
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
  pressToolbar(HIGHLIGHT);
  select("Other words");
  showToolbar();
  const [event] = received as { origin?: { range?: Range } }[];
  expect(event.origin?.range?.toString()).toBe("Hypertext is text");
});

it("runs a press that ends after the toolbar of the UI came", async () => {
  const standby = await setupUnsavedPage();
  select();
  await vi.waitFor(() => expect(standby.starts).toHaveLength(1));
  standby.showToolbar();
  standby.pressToolbar(HIGHLIGHT);
  expect(standby.received).toEqual([PRESSED]);
});

it("gives the account of a press, also when another one signs in before the UI is there", async () => {
  const standby = await setupUnsavedPage();
  const { firstUser, logic, modules, pressToolbar, secondUser } = standby;
  const signIn = (user: typeof firstUser) =>
    modules.auth.events.emit({
      type: "authStateChanged",
      user,
      hasAuthSession: true,
    });
  select();
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
  pressToolbar(HIGHLIGHT);
  await signIn(secondUser);
  pressToolbar({ ...HIGHLIGHT, button: "note" });
  standby.showToolbar();
  expect(standby.received).toMatchObject([
    { press: { button: "highlight" }, origin: { userId: firstUser.id } },
    { press: { button: "note" }, origin: { userId: secondUser.id } },
  ]);
});

it("keeps the toolbar off for the session after Shift+Escape", async () => {
  const { logic, received, starts, showUi, toolbar } = await setupUnsavedPage();
  select();
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", shiftKey: true }),
  );
  toolbar.show.mockClear();
  select("Other words");
  await rest();
  expect(toolbar.show).not.toHaveBeenCalled();
  expect(starts).toHaveLength(0);
  logic.openActions();
  showUi();
  expect(received).toContainEqual({ type: "standbyToolbarTurnedOff" });
});

it("tells that the toolbar did not load, and loads only it again", async () => {
  const load = vi
    .fn(async () => {})
    .mockRejectedValueOnce(new Error("Failed to fetch"));
  const { logic, starts, toolbar } = await setupUnsavedPage({
    loadToolbar: load,
  });
  select();
  await vi.waitFor(() => expect(logic.state.isToolbarBroken).toBe(true));
  await rest();
  // The in-page UI does not come in its place.
  expect(starts).toHaveLength(0);
  expect(logic.state.isToolbarShown).toBe(false);

  logic.retry();
  expect(starts).toHaveLength(0);
  await vi.waitFor(() => expect(logic.state.isToolbarShown).toBe(true));
  expect(logic.state.isToolbarBroken).toBe(false);
  expect(load).toHaveBeenCalledTimes(2);
  expect(toolbar.show).toHaveBeenCalledOnce();
  // The rest loads as after any other selection.
  await vi.waitFor(() => expect(starts).toHaveLength(1));
});

it("takes the failure away when nothing is selected any more, because a retry has no text", async () => {
  const { logic } = await setupUnsavedPage({
    loadToolbar: () => Promise.reject(new Error("Failed to fetch")),
  });
  select();
  await vi.waitFor(() => expect(logic.state.isToolbarBroken).toBe(true));
  window.getSelection()?.removeAllRanges();
  send("selectionchange");
  expect(logic.state.isToolbarBroken).toBe(false);
});

it("shows the failure at the text that is selected last", async () => {
  const { promise, reject } = Promise.withResolvers<void>();
  const { logic } = await setupUnsavedPage({ loadToolbar: () => promise });
  const places = new Map([
    ["Hypertext is text", new DOMRect(10, 20, 30, 10)],
    ["Other words", new DOMRect(10, 400, 30, 10)],
  ]);
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Range) {
      return places.get(this.toString()) ?? new DOMRect();
    },
  );
  for (const text of places.keys()) select(text);
  reject(new Error("Failed to fetch"));
  await vi.waitFor(() => expect(logic.state.isToolbarBroken).toBe(true));
  expect(logic.state.noticePlace).toEqual(places.get("Other words"));
});

it("shows no failure for text that is not selected any more", async () => {
  const { promise, reject } = Promise.withResolvers<void>();
  const { logic } = await setupUnsavedPage({ loadToolbar: () => promise });
  select();
  window.getSelection()?.removeAllRanges();
  send("selectionchange");
  reject(new Error("Failed to fetch"));
  await rest();
  expect(logic.state.isToolbarBroken).toBe(false);
});

describe("the first press", () => {
  /** A press at a place where the browser finds this node. */
  async function pressOn(html: string, find: (page: Element) => Node | null) {
    const load = vi.fn(async () => {});
    await setupUnsavedPage({ loadToolbar: load });
    const page = document.createElement("div");
    page.innerHTML = html;
    document.body.append(page);
    const offsetNode = find(page);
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
    return {
      load,
      start: (clientX: number) => {
        window.dispatchEvent(
          Object.assign(new Event("pointerdown"), { clientX, clientY: 105 }),
        );
        page.dispatchEvent(new Event("selectstart", { bubbles: true }));
      },
    };
  }
  const text = (selector: string) => (page: Element) =>
    page.querySelector(selector)?.firstChild ?? null;

  it("loads the toolbar for a press on text, before anything is selected", async () => {
    const { load, start } = await pressOn("<p>Hypertext</p>", text("p"));
    start(110);
    expect(window.getSelection()?.toString()).toBe("");
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  });

  it.each([
    ["an empty place beside the text", "<p>Hypertext</p>", "p", 400],
    ["an image", "<p><img alt='A map'></p>", "p", 110],
    ["a link", "<a href='/next'>Next</a>", "a", 110],
    ["a button", "<button>Send</button>", "button", 110],
  ])("loads nothing for a press on %s", async (_place, html, selector, x) => {
    const { load, start } = await pressOn(html, text(selector));
    start(x);
    await rest();
    expect(load).not.toHaveBeenCalled();
  });
});
