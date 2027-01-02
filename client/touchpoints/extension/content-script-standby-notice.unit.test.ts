import { expect, it, vi } from "vitest";
import {
  getNotice,
  moveToCorner,
  movePointer,
  pressAlt,
  pressNotice,
  sendKey,
  setupIdlePage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";

// The notice is in the corner that brings up the button of Memex.
it.each([
  { way: "the pointer", approach: moveToCorner },
  { way: "Tab", approach: () => sendKey("keydown", { key: "Tab" }) },
])(
  "the notice of a failed load stays for $way on its way to 'Close', which drops the first use",
  async ({ approach }) => {
    const { received, showUi, starts } = await setupIdlePage();
    pressAlt("S");
    starts[0].fail(new Error("Failed to fetch"));
    await vi.waitFor(() => expect(getNotice()).not.toBeNull());

    approach();
    expect(getNotice()).not.toBeNull();
    expect(starts).toHaveLength(1);

    pressNotice("Close");
    movePointer(10, 10);
    approach();
    expect(starts).toHaveLength(2);
    showUi();
    expect(received).not.toContainEqual(
      expect.objectContaining({ type: "shortcutTriggered" }),
    );
  },
);

it("a press on the notice keeps the selected text, which 'Try again' needs", async () => {
  const { starts } = await setupIdlePage();
  pressAlt("S");
  starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() => expect(getNotice()).not.toBeNull());
  const press = new MouseEvent("mousedown", {
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  getNotice()!.querySelector("button")!.dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
});
