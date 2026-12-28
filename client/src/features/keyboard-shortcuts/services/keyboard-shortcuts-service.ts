import type { UIServicesDeps } from "@/features/core/live/services/content-script/types";
import {
  createMobileHotkeyDiagnosticRuntimeId,
  postMobileHotkeyDiagnostic,
} from "@/features/core/utils/mobile-hotkey-diagnostics";
import { isInsideEditor } from "@/features/core/utils/editor-detection";
import { convertShortcutToCombo } from "../utils/shortcut-combo";
import type { KeyboardShortcut } from "@app/common/features/users/types";
import type {
  KeyboardShortcutsServiceInterface,
  ShortcutBindingOptions,
  ShortcutTriggerEvent,
} from "../types";
import { ShortcutMatcher } from "../utils/shortcut-matcher";

export class KeyboardShortcutsService implements KeyboardShortcutsServiceInterface {
  private isInitialized = false;
  private readonly matcher = new ShortcutMatcher();
  private pendingBindings = new Map<
    string,
    {
      onShortcutTriggered?: (event?: ShortcutTriggerEvent) => void;
      options?: ShortcutBindingOptions;
    }
  >();
  private readonly diagnosticsRuntimeId =
    createMobileHotkeyDiagnosticRuntimeId("keyboard-shortcuts");
  private diagnosticBindingSequence = 0;

  constructor(private readonly deps: Pick<UIServicesDeps, "document">) {}

  initialize(): Promise<void> {
    if (!this.isInitialized) {
      this.matcher.start();
      this.bindPendingShortcuts();
    }
    return Promise.resolve();
  }

  private bindPendingShortcuts(): void {
    this.isInitialized = true;

    postMobileHotkeyDiagnostic({
      stage: "service-initialized",
      runtimeId: this.diagnosticsRuntimeId,
      details: { pendingBindingCount: this.pendingBindings.size },
    });

    for (const [shortcutCombo, binding] of this.pendingBindings.entries()) {
      this.bindCombo(
        shortcutCombo,
        binding.onShortcutTriggered,
        binding.options,
      );
    }

    this.pendingBindings.clear();
  }

  cleanup(): Promise<void> {
    this.pendingBindings.clear();
    if (this.isInitialized) {
      this.isInitialized = false;
      this.matcher.stop();
      postMobileHotkeyDiagnostic({
        stage: "service-cleaned-up",
        runtimeId: this.diagnosticsRuntimeId,
      });
    }
    return Promise.resolve();
  }

  bindShortcut(
    shortcut: KeyboardShortcut,
    onShortcutTriggered?: (event?: ShortcutTriggerEvent) => void,
    options?: ShortcutBindingOptions,
  ) {
    const shortcutCombos = this.getShortcutCombos(shortcut, options);

    if (!this.isInitialized) {
      for (const shortcutCombo of shortcutCombos) {
        this.pendingBindings.set(shortcutCombo, {
          onShortcutTriggered,
          options,
        });
        postMobileHotkeyDiagnostic({
          stage: "binding-queued",
          runtimeId: this.diagnosticsRuntimeId,
          shortcutCombo,
        });
      }
      return;
    }

    for (const shortcutCombo of shortcutCombos) {
      this.bindCombo(shortcutCombo, onShortcutTriggered, options);
    }
  }

  private getShortcutCombos(
    shortcut: KeyboardShortcut,
    options?: ShortcutBindingOptions,
  ): string[] {
    const shortcutCombo = convertShortcutToCombo(shortcut);
    if (!shortcutCombo) {
      throw new Error("Invalid shortcut");
    }

    const baseCombo = [shortcutCombo];
    if (
      options?.allowShiftModifier !== true ||
      shortcut.some((part) => part.toLowerCase() === "shift")
    ) {
      return baseCombo;
    }

    return [...baseCombo, `Shift+${shortcutCombo}`];
  }

  private bindCombo(
    shortcutCombo: string,
    onShortcutTriggered?: (event?: ShortcutTriggerEvent) => void,
    options?: ShortcutBindingOptions,
  ) {
    this.diagnosticBindingSequence += 1;
    const bindingId = `${this.diagnosticsRuntimeId}:binding:${this.diagnosticBindingSequence}`;
    postMobileHotkeyDiagnostic({
      stage: "binding-registered",
      runtimeId: this.diagnosticsRuntimeId,
      bindingId,
      shortcutCombo,
    });

    this.matcher.bind(shortcutCombo, (event) => {
      if (isInsideEditor(event, this.deps.document)) {
        return;
      }
      event.preventDefault();
      postMobileHotkeyDiagnostic({
        stage: "shortcut-triggered",
        runtimeId: this.diagnosticsRuntimeId,
        bindingId,
        traceId: bindingId,
        shortcutCombo,
        details: { shiftKey: event.shiftKey },
      });
      onShortcutTriggered?.({
        shiftKey: event.shiftKey,
        diagnosticTraceId: bindingId,
      });
    });
  }

  unbindShortcut(shortcut: KeyboardShortcut, options?: ShortcutBindingOptions) {
    const shortcutCombos = this.getShortcutCombos(shortcut, options);

    if (!this.isInitialized) {
      for (const shortcutCombo of shortcutCombos) {
        this.pendingBindings.delete(shortcutCombo);
      }
      return;
    }

    for (const shortcutCombo of shortcutCombos) {
      this.matcher.unbind(shortcutCombo);
    }
  }
}
