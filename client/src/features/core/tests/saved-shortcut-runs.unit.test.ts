// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import type { KeyboardShortcut } from "@app/common/features/users/types";
import { KeyboardShortcutsService } from "@/features/keyboard-shortcuts/services/keyboard-shortcuts-service";
import { KeyboardShortcutInputLogic } from "@/features/settings/ui/keyboard-shortcut-input/keyboard-shortcut-input-logic";

const letters = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", (key) => `Key${key}`);
const digits = Array.from("0123456789", (key) => `Digit${key}`);
const functionKeys = Array.from({ length: 24 }, (_, i) => `F${i + 1}`);
const SAVABLE_KEYS = [
  ...letters,
  ...digits,
  ...functionKeys,
  ..."ArrowUp ArrowDown ArrowLeft ArrowRight".split(" "),
  ..."Enter NumpadEnter Space Tab Backspace Delete".split(" "),
];

// On Windows the settings save the Windows key as "cmd", which runs with Ctrl.
it.each([
  { platform: "MacIntel", modifier: "MetaLeft" },
  { platform: "MacIntel", modifier: "ControlLeft" },
  { platform: "MacIntel", modifier: "AltLeft" },
  { platform: "MacIntel", modifier: "ShiftLeft" },
  { platform: "Win32", modifier: "ControlLeft" },
  { platform: "Win32", modifier: "AltLeft" },
  { platform: "Win32", modifier: "ShiftLeft" },
])(
  "saves each key with $modifier on $platform as a shortcut that runs",
  async ({ platform, modifier }) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const saved: KeyboardShortcut[] = [];
    const logic = new KeyboardShortcutInputLogic({
      logger: new MemoryLoggerService(),
      initialInputs: {
        value: ["alt", "f"],
        onSave: async (shortcut) => void saved.push(shortcut),
      },
    });
    onTestFinished(() => logic.cleanup());
    await logic.initialize();
    const service = new KeyboardShortcutsService({ document });
    onTestFinished(() => service.cleanup());
    await service.initialize();
    const press = (key: string) => {
      for (const type of ["keydown", "keyup"]) {
        for (const code of [modifier, key]) {
          const event = new KeyboardEvent(type, { code });
          Object.defineProperty(event, "isTrusted", { value: true });
          window.dispatchEvent(event);
        }
      }
    };

    const ran: string[] = [];
    for (const key of SAVABLE_KEYS) {
      logic.startEditing();
      press(key);
      logic.stopEditing();
      const shortcut = saved.at(-1)!;
      service.bindShortcut(shortcut, () => ran.push(key));
      press(key);
      service.unbindShortcut(shortcut);
    }

    expect(saved).toHaveLength(SAVABLE_KEYS.length);
    expect(ran).toEqual(SAVABLE_KEYS);
  },
);
