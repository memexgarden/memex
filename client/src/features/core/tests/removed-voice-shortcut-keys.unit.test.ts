// @vitest-environment happy-dom
import { expect, it, onTestFinished } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import {
  hydrateUserSettingsFromStorage,
  serializeUserSettingsForStorage,
} from "@app/common/features/core/utils/settings/user-settings-serialization";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { KeyboardShortcutsService } from "@/features/keyboard-shortcuts/services/keyboard-shortcuts-service";
import { backfillSettings } from "@/features/settings/utils/settings-backfill";
import { rebindSettingsShortcuts } from "@/features/settings/utils/settings-shortcut-bindings";

it("leaves Alt+R to the page and still runs a changed shortcut", async () => {
  const keyboardShortcuts = new KeyboardShortcutsService({ document });
  onTestFinished(() => keyboardShortcuts.cleanup());
  await keyboardShortcuts.initialize();
  const stored = hydrateUserSettingsFromStorage({
    ...serializeUserSettingsForStorage(hydrateUserSettingsFromStorage(null)),
    search: { enabled: true, shortcut: ["alt", "j"] },
  });
  stored.shortcuts.actions.push({
    id: "toggleAudioRecording",
    label: "Start or stop recording",
    description: "",
    config: { enabled: true, shortcut: ["alt", "r"] },
  } as never);
  const settings = backfillSettings(stored);
  const events = new EventEmitter<ExtUIEvent>();
  const received: ExtUIEvent[] = [];
  events.listen((event) => void received.push(event));
  rebindSettingsShortcuts({
    deps: {
      keyboardShortcuts,
      events,
      browserLocation: { getCurrentUrl: () => "https://example.com/" },
      isPageReadyForStorageOps: () => true,
    } as never,
    prevState: undefined,
    prevShortcutsAllowed: false,
    nextState: settings,
    getSettings: () => settings,
  });
  const press = (type: string, code: string) => {
    const event = new KeyboardEvent(type, { code, cancelable: true });
    Object.defineProperty(event, "isTrusted", { value: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  press("keydown", "AltLeft");
  expect(press("keydown", "KeyR")).toBe(false);
  press("keyup", "KeyR");
  expect(received).toEqual([]);
  expect(press("keydown", "KeyJ")).toBe(true);
  expect(received).toMatchObject([{ shortcutId: "search" }]);
});
