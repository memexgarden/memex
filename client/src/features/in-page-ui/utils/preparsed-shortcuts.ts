import type {
  ShortcutActionId,
  UserSettings,
} from "@app/common/features/users/types";
import type { PreparsedShortcut } from "../types";

/** The actions for which `settings-shortcut-bindings.ts` allows Shift. */
const SHIFT_ACTIONS: readonly ShortcutActionId[] = [
  "search",
  "askAi",
  "savePage",
];

const MODIFIERS: Record<string, "alt" | "ctrl" | "accel" | "shift"> = {
  alt: "alt",
  option: "alt",
  control: "ctrl",
  ctrl: "ctrl",
  cmd: "accel",
  command: "accel",
  meta: "accel",
  shift: "shift",
};

const KEY_CODES: Record<string, string[]> = {
  up: ["ArrowUp"],
  down: ["ArrowDown"],
  left: ["ArrowLeft"],
  right: ["ArrowRight"],
  enter: ["Enter", "NumpadEnter"],
  space: ["Space"],
  tab: ["Tab"],
  escape: ["Escape"],
  esc: ["Escape"],
  backspace: ["Backspace"],
  delete: ["Delete"],
};

/** The `event.code` of a key, as `keyboard-shortcuts/utils/shortcut-combo.ts` names it. */
function getKeyCodes(key: string): string[] {
  if (/^[a-z]$/.test(key)) return [`Key${key.toUpperCase()}`];
  if (/^[0-9]$/.test(key)) return [`Digit${key}`];
  if (/^f[0-9]{1,2}$/.test(key)) return [key.toUpperCase()];
  // No key has a name in lower case, so an unknown name never runs.
  return KEY_CODES[key] ?? [];
}

/** The same keys as `ShortcutMatcher`, for a script without that service. */
export function preparseShortcut({
  id,
  config,
}: UserSettings["shortcuts"]["actions"][number]): PreparsedShortcut[] {
  if (!config.enabled) return [];
  const parts = config.shortcut.map((part) => part.toLowerCase());
  const modifiers = new Set(parts.map((part) => MODIFIERS[part]));
  const keys = parts.filter((part) => !MODIFIERS[part]);
  if (keys.length !== 1) return [];
  const isMac = /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
  return getKeyCodes(keys[0]).map((code) => ({
    id,
    code,
    alt: modifiers.has("alt"),
    ctrl: modifiers.has("ctrl") || (!isMac && modifiers.has("accel")),
    meta: isMac && modifiers.has("accel"),
    shift: modifiers.has("shift"),
    anyShift: SHIFT_ACTIONS.includes(id),
  }));
}

export function findPressedShortcut(
  shortcuts: PreparsedShortcut[],
  event: KeyboardEvent,
): PreparsedShortcut | undefined {
  return shortcuts.find(
    ({ code, alt, ctrl, meta, shift, anyShift }) =>
      code === event.code &&
      alt === event.altKey &&
      ctrl === event.ctrlKey &&
      meta === event.metaKey &&
      (shift === event.shiftKey || (anyShift && event.shiftKey)),
  );
}
