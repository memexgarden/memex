interface Binding {
  combo: string;
  run: (event: KeyboardEvent) => void;
}

const isMac = () => /Mac|iPhone|iPod|iPad/i.test(navigator.platform);

/** The physical keys (`event.code`) that a part of a combo stands for. */
function getKeyCodes(part: string): string[] {
  switch (part) {
    case "Alt":
    case "Control":
    case "Shift":
      return [`${part}Left`, `${part}Right`];
    case "Accel":
      return isMac()
        ? ["MetaLeft", "MetaRight"]
        : ["ControlLeft", "ControlRight"];
    case "AnyEnter":
      return ["Enter", "NumpadEnter"];
    default:
      return [part];
  }
}

/**
 * Runs the bindings of a combo, such as "Alt+KeyM", when exactly its keys are
 * down. It imports nothing, so a small script can hold it.
 */
export class ShortcutMatcher {
  private bindings: Binding[] = [];
  // A key without a keyup is here twice after its next keydown.
  private keysDown: string[] = [];

  start(): void {
    window.addEventListener("keydown", this.handleKeyDown, true);
    window.addEventListener("keyup", this.handleKeyUp, true);
    window.addEventListener("visibilitychange", this.handleVisibilityChange);
    window.addEventListener("blur", this.releaseKeys);
    window.addEventListener("pagehide", this.releaseKeys);
  }

  stop(): void {
    window.removeEventListener("keydown", this.handleKeyDown, true);
    window.removeEventListener("keyup", this.handleKeyUp, true);
    window.removeEventListener("visibilitychange", this.handleVisibilityChange);
    window.removeEventListener("blur", this.releaseKeys);
    window.removeEventListener("pagehide", this.releaseKeys);
    this.bindings = [];
    this.releaseKeys();
  }

  bind(combo: string, run: Binding["run"]): void {
    // A new array, because a binding can change the bindings while they run.
    this.bindings = [...this.bindings, { combo, run }];
  }

  unbind(combo: string): void {
    this.bindings = this.bindings.filter((binding) => binding.combo !== combo);
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat) return;
    this.releaseKeysWithoutKeyUp();
    this.keysDown.push(event.code);
    if (!event.isTrusted) return;
    for (const { combo, run } of this.bindings) {
      if (this.isDown(combo)) run(event);
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.releaseKeysWithoutKeyUp();
    this.keysDown = this.keysDown.filter((code) => code !== event.code);
  };

  private readonly handleVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") this.releaseKeys();
  };

  private readonly releaseKeys = (): void => {
    this.keysDown = [];
  };

  /**
   * macOS sends no keyup for a key that is released while Cmd is down, except
   * for a modifier. So the other keys count as released until the next press.
   */
  private releaseKeysWithoutKeyUp(): void {
    if (!isMac() || !getKeyCodes("Accel").some(this.isKeyDown)) return;
    this.keysDown = this.keysDown.filter((code) =>
      /^(Meta|Alt|Control|Shift)/.test(code),
    );
  }

  private readonly isKeyDown = (code: string): boolean =>
    this.keysDown.includes(code);

  private isDown(combo: string): boolean {
    const parts = combo.split("+");
    return (
      parts.length === this.keysDown.length &&
      parts.every((part) => getKeyCodes(part).some(this.isKeyDown))
    );
  }
}
