import type { UserSettings } from "@app/common/features/users/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { EarlyKey } from "../../types";
import {
  getLiveTextSelectionRange,
  isSameRange,
} from "../../utils/live-text-selection";
import { isOpenPage } from "../../utils/page-address";
import {
  findPressedShortcut,
  preparseShortcut,
} from "../../utils/preparsed-shortcuts";
import { isSelectionConsumingEvent } from "./site-shell-events";

/** After a longer wait, a shortcut would surprise the person. */
const EARLY_KEY_LIFETIME_MS = 15_000;
const isRecent = ({ event }: EarlyKey): boolean =>
  performance.now() - event.timeStamp < EARLY_KEY_LIFETIME_MS;

/** The person can have changed the selection since the key. */
function selectAgain(range: Range | null): void {
  if (isSameRange(getLiveTextSelectionRange(window), range)) return;
  const selection = window.getSelection();
  selection?.removeAllRanges();
  if (range && !range.collapsed && range.startContainer.isConnected) {
    selection?.addRange(range);
  }
}

/** Shortcut keys from before the shortcuts work, with their page. */
export class SiteShellEarlyKeys {
  private keys: EarlyKey[] = [];

  constructor(
    private readonly deps: {
      emit(event: ExtUIEvent): void;
      /** Null while the shortcuts do not work on the open page. */
      getWorkingSettings(): UserSettings | null;
    },
  ) {}

  /** A key that comes while the page loads waits for the shortcuts. */
  keep(key: EarlyKey): void {
    if (this.deps.getWorkingSettings()) return;
    this.keys = [...this.keys.filter(isRecent), key];
  }

  clear(): void {
    this.keys = [];
  }

  run(): void {
    const settings = this.deps.getWorkingSettings();
    if (!settings || this.keys.length === 0) return;
    const keys = this.keys.filter(isRecent);
    this.keys = [];
    let ranShortcut = false;
    const shortcuts = settings.shortcuts.actions.flatMap(preparseShortcut);
    for (const { event, url, selection } of keys) {
      if (!isOpenPage(url)) continue;
      if (event.type === "keyup") {
        // The toolbar waits for the release after a shortcut.
        if (ranShortcut) {
          this.deps.emit({ type: "standbyInputReplayed", key: event });
        }
        continue;
      }
      const shortcut = findPressedShortcut(shortcuts, event);
      if (!shortcut) continue;
      ranShortcut = true;
      const triggered: ExtUIEvent = {
        type: "shortcutTriggered",
        shortcutId: shortcut.id,
        ...(event.shiftKey ? { shiftKey: true } : {}),
      };
      if (isSelectionConsumingEvent(triggered)) selectAgain(selection);
      // The toolbar tells a second press with the modifier still down.
      this.deps.emit({ type: "standbyInputReplayed", key: event });
      this.deps.emit(triggered);
    }
  }
}
