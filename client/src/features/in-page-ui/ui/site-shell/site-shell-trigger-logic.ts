import { Logic } from "@app/common/features/core/logic/logic";

/** A pointer that only passes the button does not open the actions. */
const OPEN_DELAY_MS = 150;

interface SiteShellTriggerInputs {
  openRibbon(): void;
}

/** The corner button opens its actions on a press, or when the pointer rests. */
export class SiteShellTriggerLogic extends Logic<
  { initialInputs: SiteShellTriggerInputs },
  Record<string, never>
> {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private isPressed = false;

  constructor(deps: { initialInputs: SiteShellTriggerInputs }) {
    super({ deps, initialState: {} });
  }

  protected async onInitialize(): Promise<void> {
    this.registerCleanup(this.handleLeave);
  }

  /** Runs before the click reaches the button. */
  handlePress = (): void => {
    this.isPressed = true;
  };

  handleLeave = (): void => {
    clearTimeout(this.timer);
    this.timer = undefined;
  };

  /** The button calls it for a pointer that comes, and for a click. */
  open = (): void => {
    this.handleLeave();
    if (this.isPressed) {
      this.isPressed = false;
      this.currentInputs.openRibbon();
      return;
    }
    this.timer = setTimeout(
      () => this.currentInputs.openRibbon(),
      OPEN_DELAY_MS,
    );
  };
}
