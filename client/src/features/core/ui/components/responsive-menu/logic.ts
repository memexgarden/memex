import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { Logic } from "@app/common/features/core/logic/logic";
import { waitForNextPaint } from "@/features/core/utils/wait-for-next-paint";

interface Inputs<
  Details extends { isCanceled: boolean; reason: string; cancel(): void },
> {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean, details: Details) => void;
  /** The sheet stays mounted while closed, so the menu opens after it. */
  keepSheetMounted?: boolean;
}

interface State {
  open: boolean;
  /**
   * The sheet of the open menu has begun its slide-in, so the menu may open.
   * True from the start for a sheet that is not kept, also if the owner starts
   * to keep it while it is open.
   */
  hasSheetStarted: boolean;
  submenu: string | null;
  submenuHost: HTMLDivElement | null;
}

export class ResponsivePopupLogic<
  Details extends { isCanceled: boolean; reason: string; cancel(): void },
> extends Logic<{ initialInputs: Inputs<Details> }, State> {
  constructor(deps: { initialInputs: Inputs<Details> }) {
    super({
      deps,
      initialState: {
        open: deps.initialInputs.defaultOpen ?? false,
        hasSheetStarted:
          deps.initialInputs.defaultOpen === true &&
          !deps.initialInputs.keepSheetMounted,
        submenu: null,
        submenuHost: null,
      },
    });
  }

  protected async onInitialize() {
    if (this.state.open && !this.state.hasSheetStarted)
      await this.waitForSheetStart();
  }

  /** The drawer paints its start position in one frame and moves in the next. */
  private waitForSheetStart(): Promise<void> {
    const { signal } = this;
    const nextPaint = Effect.promise(() => waitForNextPaint(signal));
    return runBoundaryEffect(
      Effect.gen({ self: this }, function* () {
        yield* nextPaint;
        yield* nextPaint;
        if (!signal.aborted && this.state.open) {
          this.setState({ hasSheetStarted: true });
        }
      }),
    );
  }

  protected onInputsChange(previous: Inputs<Details>) {
    if (previous.open && this.currentInputs.open === false) {
      this.setState({ submenu: null });
    }
  }

  changeOpen = (open: boolean, details: Details) => {
    // The enclosing drawer owns outside presses and focus containment.
    if (
      !open &&
      (details.reason === "outside-press" || details.reason === "focus-out")
    ) {
      details.cancel();
      return;
    }
    this.currentInputs.onOpenChange?.(open, details);
    if (details.isCanceled) return;
    if (this.currentInputs.open === undefined) {
      const waitsForSheet =
        open && this.currentInputs.keepSheetMounted === true;
      this.setState({ open, hasSheetStarted: open && !waitsForSheet });
      if (waitsForSheet) void this.waitForSheetStart();
    }
    if (!open) this.setState({ submenu: null, hasSheetStarted: false });
  };

  /**
   * A menu that has not opened yet ignores its own close, so a kept sheet
   * that the person dismissed at once would stay open without this.
   */
  finishClose = () => {
    if (this.state.open) this.setState({ open: false, hasSheetStarted: false });
  };

  showSubmenu = (submenu: string | null) => {
    this.setState({ submenu });
  };

  setSubmenuHost = (submenuHost: HTMLDivElement | null) => {
    this.setState({ submenuHost });
  };
}
