import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { UserSettings } from "@app/common/features/users/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { KeyboardShortcutsServiceInterface } from "@/features/keyboard-shortcuts/types";

/** Binds the shortcuts as the settings of the in-page UI do. */
export interface StandbyShortcutBindings {
  /** Returns whether the page allows shortcuts, for the next call. */
  rebind(params: {
    deps: {
      browserLocation: { getCurrentUrl(): string };
      isPageReadyForStorageOps(): boolean;
      keyboardShortcuts: KeyboardShortcutsServiceInterface;
      events: Pick<EventEmitter<ExtUIEvent>, "emitDetached">;
    };
    prevState: UserSettings | undefined;
    prevShortcutsAllowed: boolean;
    nextState: UserSettings;
    getSettings(): UserSettings | undefined;
  }): boolean;
  unbind(
    keyboardShortcuts: KeyboardShortcutsServiceInterface,
    settings: UserSettings | undefined,
  ): void;
}

/**
 * The keyboard shortcuts of the standby, for the in-page UI. They keep the
 * keys that the person holds down. The bindings of the UI wait until it can
 * handle them. Until then the bindings of the standby stay, so a press never
 * runs twice.
 */
export class HeldKeyboardShortcuts implements KeyboardShortcutsServiceInterface {
  private waiting: (() => void)[] | null = [];

  constructor(private readonly shortcuts: KeyboardShortcutsServiceInterface) {}

  release(): void {
    const changes = this.waiting ?? [];
    this.waiting = null;
    for (const change of changes) change();
  }

  // The standby started the service.
  async initialize(): Promise<void> {
    if (!this.waiting) await this.shortcuts.initialize();
  }

  // A UI that stops before it took over leaves the standby its shortcuts.
  async cleanup(): Promise<void> {
    if (!this.waiting) await this.shortcuts.cleanup();
  }

  bindShortcut: KeyboardShortcutsServiceInterface["bindShortcut"] = (...args) =>
    this.change(() => this.shortcuts.bindShortcut(...args));

  unbindShortcut: KeyboardShortcutsServiceInterface["unbindShortcut"] = (
    ...args
  ) => this.change(() => this.shortcuts.unbindShortcut(...args));

  private change(run: () => void): void {
    if (this.waiting) this.waiting.push(run);
    else run();
  }
}
