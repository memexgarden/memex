import { Effect } from "effect";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import {
  observeSelectionPosition,
  positionSelectionOverlay,
} from "@/features/core/ui/components/overlay/selection-position";
import { attachUiStylesToShadowRoot } from "@/features/ui-theme/utils/shadow-root-styles";
import { applyThemeModeToTarget } from "@/features/ui-theme/utils/mode";
import { resolveUIThemePreference } from "@/features/ui-theme/utils/ui-theme-bootstrap";
import type { PageStandbySettings } from "../../types";
import { keepHostAttached } from "../../utils/keep-host-attached";
import { isSameRange } from "../../utils/live-text-selection";
import {
  createSelectionRangeVirtualElement,
  getSelectionRangeContextElement,
} from "../highlighting-tooltip/selection-anchor";
import { SelectionToolbar } from "../highlighting-tooltip/selection-toolbar";
import type {
  SelectionToolbarButton,
  SelectionToolbarPress,
} from "../highlighting-tooltip/selection-toolbar-types";
import { createToolbarFontPreload } from "../highlighting-tooltip/toolbar-font-preload";
import { shadowRootIsolationVariants } from "../shadow-root-isolation";

/** Above the in-page UI, whose toolbar comes to the same place. */
const HOST_STYLE =
  "position: fixed; top: 0; left: 0; z-index: 2147483001; visibility: hidden; opacity: 1 !important;";

export type StandbyToolbarLook = Pick<
  PageStandbySettings,
  "theme" | "highlightColor"
>;

export interface StandbyToolbarPress extends SelectionToolbarPress {
  button: SelectionToolbarButton;
}

interface WaitingPress {
  button: SelectionToolbarButton;
  range: Range | null;
}

/**
 * The toolbar for selected text until the in-page UI brings its own. It only
 * passes on what the person presses, and `StandbyToolbarControl` decides when
 * it shows.
 */
export class StandbyToolbar {
  private readonly controller = new AbortController();
  private readonly host: HTMLElement;
  private readonly container: HTMLElement;
  private readonly root;
  /** Without it the toolbar would change its width after it shows. */
  private readonly font: Promise<void>;
  private range: Range | null = null;
  private context: Element | undefined;
  private stopFollowing: (() => void) | null = null;
  private look: StandbyToolbarLook;
  private waiting: WaitingPress[] = [];
  private isPressed = false;
  private isRemovalDue = false;

  /** Builds the hidden toolbar, so that a selection only has to place it. */
  constructor(
    private readonly page: Document,
    look: StandbyToolbarLook,
    private readonly onPress: (press: StandbyToolbarPress) => void,
  ) {
    this.look = look;
    this.host = page.createElement("div");
    this.host.id = "memex-in-page-standby-toolbar-host";
    this.host.style.cssText = HOST_STYLE;
    const shadow = this.host.attachShadow({ mode: "open" });
    attachUiStylesToShadowRoot(shadow);
    this.container = page.createElement("div");
    this.container.className = shadowRootIsolationVariants({
      touchPassthrough: false,
    });
    shadow.append(this.container);
    page.documentElement.append(this.host);
    const { signal } = this.controller;
    signal.addEventListener("abort", keepHostAttached(this.host));
    this.followPointer(signal);
    this.root = createRoot(this.container);
    this.render();
    this.font = createToolbarFontPreload().start(this.container);
  }

  show(range: Range, look: StandbyToolbarLook): Promise<void> {
    this.look = look;
    this.range = range;
    this.render();
    return runBoundaryEffect(
      Effect.all([this.follow(range), Effect.promise(() => this.font)], {
        concurrency: "unbounded",
        discard: true,
      }).pipe(
        Effect.map(() => {
          // Another call can have hidden it in the meantime.
          if (this.range === range) this.host.style.visibility = "visible";
        }),
      ),
    );
  }

  hide(): void {
    this.range = null;
    this.stopFollowing?.();
    this.stopFollowing = null;
    this.host.style.visibility = "hidden";
    if (this.waiting.length > 0) {
      this.waiting = [];
      this.render();
    }
  }

  showWaiting(button: SelectionToolbarButton): void {
    const range = this.range?.cloneRange() ?? null;
    this.waiting = [...this.waiting, { button, range }];
    this.render();
  }

  /** The position of the button that has the focus of the keyboard. */
  getFocusedButton(): number | null {
    const index = [...this.container.querySelectorAll("button")].indexOf(
      this.host.shadowRoot?.activeElement as HTMLButtonElement,
    );
    return index === -1 ? null : index;
  }

  /** Waits while a pointer is down on a button, which still has to act. */
  remove(): void {
    if (this.isPressed) {
      this.isRemovalDue = true;
      return;
    }
    this.hide();
    this.controller.abort();
    this.root.unmount();
    this.host.remove();
  }

  private followPointer(signal: AbortSignal): void {
    this.host.addEventListener(
      "pointerdown",
      () => {
        this.isPressed = true;
      },
      { signal },
    );
    const release = () => {
      // The click comes after the pointer went up.
      setTimeout(() => {
        this.isPressed = false;
        if (this.isRemovalDue) this.remove();
      });
    };
    for (const type of ["pointerup", "pointercancel"]) {
      this.page.addEventListener(type, release, { capture: true, signal });
    }
  }

  /** Places the toolbar at the text, now and when the text moves. */
  private follow(range: Range): Effect.Effect<void> {
    return Effect.suspend(() => {
      const context = getSelectionRangeContextElement(range);
      if (!this.stopFollowing || context !== this.context) {
        this.stopFollowing?.();
        this.context = context;
        let isFollowing = false;
        this.stopFollowing = observeSelectionPosition(
          createSelectionRangeVirtualElement(range),
          this.host,
          () => {
            // It also calls back at once, before it returns.
            if (isFollowing) void runBoundaryEffect(this.place());
          },
          { ancestorScroll: true, elementResize: true, layoutShift: true },
        );
        isFollowing = true;
      }
      return this.place();
    });
  }

  private place(): Effect.Effect<void> {
    return Effect.suspend(() => {
      const { range } = this;
      if (!range) return Effect.void;
      return Effect.promise(() =>
        positionSelectionOverlay(
          createSelectionRangeVirtualElement(range),
          this.host,
          "bottom",
        ),
      ).pipe(
        Effect.map(({ x, y }) => {
          if (this.range === range) {
            this.host.style.transform = `translate(${x}px, ${y}px)`;
          }
        }),
      );
    });
  }

  /** A press acts on its own text. A menu opens once, whatever is selected. */
  private getWaitingButtons(): SelectionToolbarButton[] {
    return this.waiting
      .filter(
        ({ button, range }) =>
          button === "color" ||
          button === "more" ||
          isSameRange(range, this.range),
      )
      .map(({ button }) => button);
  }

  private render(): void {
    const { look, onPress } = this;
    applyThemeModeToTarget(resolveUIThemePreference(look.theme), this.host);
    const waiting = this.getWaitingButtons();
    const press = (button: SelectionToolbarButton, shiftKey = false) => {
      if (!waiting.includes(button)) onPress({ button, shiftKey });
    };
    flushSync(() =>
      this.root.render(
        <SelectionToolbar
          kind="text"
          canDelete={false}
          color={look.highlightColor}
          isColorPickerOpen={false}
          waiting={waiting}
          loadError={null}
          onRetry={() => {}}
          onAction={(action, { shiftKey }) => press(action, shiftKey)}
          onColor={() => press("color")}
          onMore={() => press("more")}
          colorButtonRef={null}
          moreButtonRef={null}
        />,
      ),
    );
  }
}
