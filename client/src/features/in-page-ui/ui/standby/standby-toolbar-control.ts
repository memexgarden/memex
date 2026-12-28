import type { SelectionToolbarButton } from "../highlighting-tooltip/selection-toolbar-types";
import { getLiveTextSelectionRange } from "../../utils/live-text-selection";
import type {
  StandbyToolbar,
  StandbyToolbarLook,
  StandbyToolbarPress,
} from "./standby-toolbar";

export type LoadStandbyToolbar = (
  look: StandbyToolbarLook,
  onPress: (press: StandbyToolbarPress) => void,
) => Promise<StandbyToolbar>;

/**
 * Loads the toolbar when somebody starts to select text, and shows it.
 * Its promises run without Effect. Reviewed: RX-15
 */
export class StandbyToolbarControl {
  private toolbar: StandbyToolbar | null = null;
  private loading: Promise<StandbyToolbar> | null = null;
  /** The last call wins over the ones that still load. */
  private isWanted = false;

  /** It shows, or it will as soon as it loaded. */
  get isShown(): boolean {
    return this.isWanted;
  }

  constructor(
    private readonly pageWindow: Window & typeof globalThis,
    private readonly load: LoadStandbyToolbar,
    private readonly onPress: (press: StandbyToolbarPress) => void,
  ) {}

  /** Builds it hidden. Fails when the browser cannot load it. */
  async prepare(look: StandbyToolbarLook): Promise<StandbyToolbar> {
    if (this.toolbar) return this.toolbar;
    this.loading ??= this.load(look, this.onPress).finally(() => {
      this.loading = null;
    });
    this.toolbar = await this.loading;
    return this.toolbar;
  }

  /** Shows it at the text that is selected then. Returns whether it shows. */
  async show(look: StandbyToolbarLook): Promise<boolean> {
    this.isWanted = true;
    const toolbar = this.toolbar ?? (await this.prepare(look));
    const range = getLiveTextSelectionRange(this.pageWindow);
    if (!this.isWanted || !range) return false;
    await toolbar.show(range, look);
    return this.isWanted;
  }

  hide(): void {
    this.isWanted = false;
    this.toolbar?.hide();
  }

  showWaiting(button: SelectionToolbarButton): void {
    this.toolbar?.showWaiting(button);
  }

  /** Returns the position of the button that had the focus of the keyboard. */
  remove(): number | null {
    this.isWanted = false;
    const { toolbar, loading } = this;
    this.toolbar = null;
    void loading?.then(
      (late) => late.remove(),
      () => undefined,
    );
    const focused = toolbar?.getFocusedButton() ?? null;
    toolbar?.remove();
    return focused;
  }
}
