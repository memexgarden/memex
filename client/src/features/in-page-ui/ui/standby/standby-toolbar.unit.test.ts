// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { StandbyToolbar } from "./standby-toolbar";

vi.mock("@/features/ui-theme/utils/shadow-root-styles", () => ({
  attachUiStylesToShadowRoot: () => {},
}));

const HOST_ID = "memex-in-page-standby-toolbar-host";
const LOOK = { theme: "light", highlightColor: "yellow" } as const;

let toolbar: StandbyToolbar | null = null;

afterEach(() => {
  toolbar?.remove();
  toolbar = null;
  vi.unstubAllGlobals();
});

function selectRange(text: string, top: number): Range {
  document.body.textContent = text;
  document.getSelection()!.selectAllChildren(document.body);
  const range = document.getSelection()!.getRangeAt(0);
  const rect = new DOMRect(200, top, 80, 20);
  range.getBoundingClientRect = () => rect;
  range.getClientRects = () => [rect] as unknown as DOMRectList;
  return range;
}

it("shows at the selected text, moves with it and passes on one press", async () => {
  const onPress = vi.fn();
  toolbar = new StandbyToolbar(document, LOOK, onPress);
  const host = document.getElementById(HOST_ID)!;
  expect(host.style.visibility).toBe("hidden");

  await toolbar.show(selectRange("Hypertext is text", 100), LOOK);
  expect(host.style.visibility).toBe("visible");
  const first = host.style.transform;
  expect(first).toContain("translate(");

  // The selection grows in the same paragraph.
  await toolbar.show(selectRange("Hypertext is text", 300), LOOK);
  expect(host.style.transform).not.toBe(first);

  host.shadowRoot!.querySelector("button")!.click();
  expect(onPress).toHaveBeenCalledTimes(1);

  toolbar.hide();
  expect(
    host
      .shadowRoot!.querySelector("#memex-tooltip")
      ?.getAttribute("data-motion"),
  ).toBe("closing");
  await vi.waitFor(() => expect(host.style.visibility).toBe("hidden"));
});

it("passes on a second press only for other text, and a menu only once", async () => {
  const onPress = vi.fn();
  toolbar = new StandbyToolbar(document, LOOK, onPress);
  const { shadowRoot } = document.getElementById(HOST_ID)!;
  const press = (label: string) => {
    const buttons = [...shadowRoot!.querySelectorAll("button")];
    const button = buttons.find(
      (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
    );
    const presses = onPress.mock.calls.length;
    button!.click();
    if (onPress.mock.calls.length > presses) {
      toolbar!.showWaiting(onPress.mock.lastCall![0].button);
    }
  };
  const range = selectRange("Hypertext is text", 100);
  const words = document.body.firstChild!;
  range.setEnd(words, "Hypertext".length);
  await toolbar.show(range, LOOK);
  press("Highlight");
  press("Highlight");
  press("Open highlight tooltip options");
  expect(onPress).toHaveBeenCalledTimes(2);

  range.setEnd(words, "Hypertext is text".length);
  await toolbar.show(range, LOOK);
  press("Highlight");
  press("Highlight");
  press("Open highlight tooltip options");
  expect(onPress.mock.calls.map(([{ button }]) => button)).toEqual([
    "highlight",
    "more",
    "highlight",
  ]);
});

it("shows only when its font is there, so that its width does not change", async () => {
  let finishFont = () => {};
  const load = vi.fn(
    () => new Promise<void>((resolve) => (finishFont = resolve)),
  );
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load },
  });
  try {
    toolbar = new StandbyToolbar(document, LOOK, vi.fn());
    const host = document.getElementById(HOST_ID)!;
    const shown = toolbar.show(selectRange("Hypertext is text", 100), LOOK);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.style.visibility).toBe("hidden");

    finishFont();
    await shown;
    expect(host.style.visibility).toBe("visible");
  } finally {
    Reflect.deleteProperty(document, "fonts");
  }
});
