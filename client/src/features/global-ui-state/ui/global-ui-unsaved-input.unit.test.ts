import { expect, it, vi } from "vitest";
import { MOBILE_UNSAVED_INPUT_STATE_MESSAGE_TYPE } from "@/features/mobile-browser/types";
import { GlobalUIOverlayController } from "./global-ui-overlay-controller";

function setup({ isInMobileApp = true } = {}) {
  const sendMessage = vi.fn<(message: string) => void>();
  const deps = {
    services: {
      globalUIBrowser: {
        getNativeMessageSender: () => (isInMobileApp ? sendMessage : undefined),
      },
    },
    fullScreenOverlayStore: { setState: () => undefined },
  };
  // The unsaved text part uses only these dependencies.
  const overlays = new GlobalUIOverlayController(
    deps as unknown as ConstructorParameters<
      typeof GlobalUIOverlayController
    >[0],
  );
  const sent = () =>
    sendMessage.mock.calls.map(([message]) => JSON.parse(message) as unknown);
  return { overlays, sent };
}

const report = (hasUnsavedInput: boolean) => ({
  type: MOBILE_UNSAVED_INPUT_STATE_MESSAGE_TYPE,
  hasUnsavedInput,
});

it("tells the mobile app once until the last owner has no unsaved text", () => {
  const { overlays, sent } = setup();
  const chat = {};
  const note = {};

  overlays.setUnsavedInput(chat, false);
  expect(sent()).toEqual([]);

  overlays.setUnsavedInput(chat, true);
  overlays.setUnsavedInput(chat, true);
  overlays.setUnsavedInput(note, true);
  overlays.setUnsavedInput(chat, false);
  expect(sent()).toEqual([report(true)]);

  overlays.setUnsavedInput(note, false);
  expect(sent()).toEqual([report(true), report(false)]);
});

it("no longer blocks the refresh after cleanup", () => {
  const { overlays, sent } = setup();
  overlays.setUnsavedInput({}, true);

  overlays.cleanUp();

  expect(sent()).toEqual([report(true), report(false)]);
});

it("stays silent outside the mobile app", () => {
  const { overlays, sent } = setup({ isInMobileApp: false });
  overlays.setUnsavedInput({}, true);
  overlays.cleanUp();
  expect(sent()).toEqual([]);
});
