import { describe, expect, it, vi } from "vitest";
import type { OnboardingPathDoc } from "@app/common/features/onboarding/types";
import {
  pressAlt,
  selectText,
  sendKey,
  setupIdlePage,
  setupStandbyPage,
} from "./test-standby-page";

const shortcutsOf = (received: { type: string }[]) =>
  received.filter(({ type }) => type === "shortcutTriggered");

const summarizeShortcutInputs = (
  received: Array<
    | { type: "standbyInputReplayed"; key: KeyboardEvent }
    | { type: "shortcutTriggered"; shortcutId: string }
    | { type: string }
  >,
) =>
  received
    .filter(
      (
        event,
      ): event is
        | { type: "standbyInputReplayed"; key: KeyboardEvent }
        | { type: "shortcutTriggered"; shortcutId: string } =>
        event.type === "standbyInputReplayed" ||
        event.type === "shortcutTriggered",
    )
    .map((event) =>
      event.type === "standbyInputReplayed"
        ? `${event.key.type}:${event.key.key}`
        : `shortcut:${event.shortcutId}`,
    );

describe("standby shortcut replay", () => {
  it("runs a shortcut that comes while the page loads the UI for a running tutorial", async () => {
    const { received, showUi, starts } = await setupStandbyPage({
      prepare: ({ modules }) =>
        modules.onboarding.saveCurrentOnboardingPath({
          version: 3,
          status: "in_progress",
          progress: {
            questionnaire: "2026-12-01T10:00:00.000Z",
            "extension-tutorial-started": "2026-12-01T10:05:00.000Z",
          },
        } as unknown as OnboardingPathDoc),
    });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    pressAlt("N");
    showUi();
    expect(shortcutsOf(received)).toEqual([
      { type: "shortcutTriggered", shortcutId: "showNotes" },
    ]);
  });

  it("replays a single early Alt+H and its Alt release in chronological order", async () => {
    const { received, showUi, starts } = await setupStandbyPage();
    sendKey("keydown", { code: "KeyH", key: "h", altKey: true });
    sendKey("keyup", { code: "AltLeft", key: "Alt" });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    showUi();
    expect(summarizeShortcutInputs(received)).toEqual([
      "keydown:h",
      "shortcut:createHighlight",
      "keyup:Alt",
    ]);
  });

  it("keeps both early Alt+H presses before the Alt release for double-press auto-highlight", async () => {
    const { received, showUi, starts } = await setupStandbyPage();
    sendKey("keydown", { code: "KeyH", key: "h", altKey: true });
    sendKey("keydown", { code: "KeyH", key: "h", altKey: true });
    sendKey("keyup", { code: "AltLeft", key: "Alt" });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    showUi();
    expect(summarizeShortcutInputs(received)).toEqual([
      "keydown:h",
      "shortcut:createHighlight",
      "keydown:h",
      "shortcut:createHighlight",
      "keyup:Alt",
    ]);
  });

  it("preserves a newer text selection when replaying a queued savePage shortcut", async () => {
    const { received, showUi } = await setupIdlePage();
    selectText("Earlier passage");
    pressAlt("S");
    selectText("Newer passage");
    showUi();
    expect(shortcutsOf(received)).toMatchObject([{ shortcutId: "savePage" }]);
    expect(window.getSelection()?.toString()).toBe("Newer passage");
  });
});
