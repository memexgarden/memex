import type { KeyboardShortcut } from "@app/common/features/users/types";

export function convertShortcutToCombo(
  normalizedShortcut: KeyboardShortcut,
): string | null {
  if (!Array.isArray(normalizedShortcut) || normalizedShortcut.length < 2) {
    return null;
  }

  const parts: string[] = [];

  for (const part of normalizedShortcut) {
    if (typeof part !== "string" || !part.trim()) {
      return null;
    }

    parts.push(convertKeyToComboPart(part));
  }

  return parts.join("+");
}

function convertKeyToComboPart(normalizedKey: string): string {
  const lower = normalizedKey.toLowerCase();

  const modifierMap: Record<string, string> = {
    cmd: "Accel",
    command: "Accel",
    meta: "Accel",
    control: "Control",
    ctrl: "Control",
    option: "Alt",
    alt: "Alt",
    shift: "Shift",
  };

  if (modifierMap[lower]) {
    return modifierMap[lower];
  }

  if (/^[a-z]$/.test(lower)) {
    return `Key${lower.toUpperCase()}`;
  }

  if (/^[0-9]$/.test(lower)) {
    return `Digit${lower}`;
  }

  if (lower === "up") return "ArrowUp";
  if (lower === "down") return "ArrowDown";
  if (lower === "left") return "ArrowLeft";
  if (lower === "right") return "ArrowRight";

  if (/^f[0-9]{1,2}$/.test(lower)) {
    return lower.toUpperCase();
  }

  const specialKeys: Record<string, string> = {
    enter: "AnyEnter",
    space: "Space",
    tab: "Tab",
    escape: "Escape",
    esc: "Escape",
    backspace: "Backspace",
    delete: "Delete",
  };

  // No key has a name in lower case, so an unknown name never runs. An error
  // here would stop the other shortcuts of the person.
  return specialKeys[lower] ?? lower;
}
