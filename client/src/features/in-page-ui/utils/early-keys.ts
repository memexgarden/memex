import { isInsideEditor } from "@/features/core/utils/editor-detection";
import type { EarlyKey } from "../types";
import { getLiveTextSelectionRange } from "./live-text-selection";

const MODIFIER_KEYS = ["Alt", "Control", "Meta", "Shift"];

/** The shortcut runs later, when other text can be selected. */
export const createEarlyKey = (event: KeyboardEvent): EarlyKey => ({
  event,
  url: window.location.href,
  selection: getLiveTextSelectionRange(window)?.cloneRange() ?? null,
});

/** Null for a key that cannot be a part of a shortcut. */
function readEarlyKey(event: KeyboardEvent): EarlyKey | null {
  if (!event.isTrusted) return null;
  if (event.type === "keyup") {
    return MODIFIER_KEYS.includes(event.key) ? createEarlyKey(event) : null;
  }
  const hasModifier = event.altKey || event.ctrlKey || event.metaKey;
  if (event.repeat || !hasModifier || isInsideEditor(event, document)) {
    return null;
  }
  return createEarlyKey(event);
}

export function listenToEarlyKeys(
  handleKey: (key: EarlyKey) => void,
  signal: AbortSignal,
): void {
  for (const type of ["keydown", "keyup"] as const) {
    window.addEventListener(
      type,
      (event) => {
        const key = readEarlyKey(event);
        if (key) handleKey(key);
      },
      { capture: true, passive: true, signal },
    );
  }
}

/** Keeps the keys until the first call of the function that it returns. */
export function collectEarlyKeys(): () => EarlyKey[] {
  const keys: EarlyKey[] = [];
  const lifetime = new AbortController();
  listenToEarlyKeys((key) => void keys.push(key), lifetime.signal);
  return () => {
    lifetime.abort();
    return keys.splice(0);
  };
}
