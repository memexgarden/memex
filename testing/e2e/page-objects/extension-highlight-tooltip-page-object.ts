import type { Browser } from "@e2e-dev/web";
import type { Locator } from "e2e";
import { IN_PAGE_UI_HOST_SELECTOR } from "../extension/in-page-ui.ts";

/**
 * The toolbar the extension shows over a text selection or a clicked
 * highlight ("Highlight selection actions"), inside the in-page UI. Build it
 * on `extension.inPage(browser)`. Locates by role and name only; never asserts.
 */
export class ExtensionHighlightTooltipPageObject {
  readonly toolbar: Locator;
  /** On a new selection: keep it as a highlight. */
  readonly highlight: Locator;
  /** On a new selection: highlight it and open the note editor. */
  readonly note: Locator;
  /** On an existing highlight: open the note editor for it. */
  readonly addNote: Locator;
  readonly askAI: Locator;
  /** On an existing highlight: remove it. */
  readonly deleteHighlight: Locator;
  readonly colors: Locator;
  readonly colorPicker: Locator;
  readonly more: Locator;

  constructor(readonly inPage: Locator) {
    this.toolbar = inPage.getByRole("toolbar", "Highlight selection actions");
    this.highlight = this.toolbar.getByRole("button", {
      name: "Highlight",
      exact: true,
    });
    this.note = this.toolbar.getByRole("button", {
      name: "Note",
      exact: true,
    });
    this.addNote = this.toolbar.getByRole("button", {
      name: "Add Note",
      exact: true,
    });
    this.askAI = this.toolbar.getByRole("button", {
      name: "Ask",
      exact: true,
    });
    this.deleteHighlight = this.toolbar.getByRole("button", "Delete highlight");
    this.colors = this.toolbar.getByRole("button", "Open highlight colors");
    this.colorPicker = inPage.getByRole("dialog").filter({ hasText: "Green" });
    this.more = this.toolbar.getByRole(
      "button",
      "Open highlight tooltip options",
    );
  }

  /**
   * A colour in the open highlight colour list, by its label ("Yellow",
   * "Green", ...). The list opens in a popover outside the toolbar.
   */
  colorOption(label: string): Locator {
    return this.inPage.getByRole("button", {
      name: new RegExp(`^${label}\\b`),
    });
  }

  /** The place and the size of every button on a new selection, in half pixels. */
  async buttonBoxes(): Promise<number[][]> {
    const { colors, highlight, note, askAI, more } = this;
    const buttons = [colors, highlight, note, askAI, more];
    const boxes = await Promise.all(
      buttons.map((button) => button.boundingBox()),
    );
    return boxes.map((box) =>
      box
        ? [box.x, box.y, box.width, box.height].map(
            (value) => Math.round(value * 2) / 2,
          )
        : [],
    );
  }

  /** The notice after an undo: "Undo 1 highlight" and "Deleting in 10s". */
  get undoNotice(): Locator {
    return this.inPage
      .getByRole("status")
      .filter({ hasText: /^Undo \d+ highlights?/ });
  }

  /** In the undo notice: cancel pending deletes and restore the highlights. */
  get cancelUndo(): Locator {
    return this.undoNotice.getByRole("button", { name: "Cancel", exact: true });
  }

  /** In the undo notice: delete the undone highlights now. */
  get deleteImmediately(): Locator {
    return this.inPage.getByRole("button", "Delete immediately");
  }

  /**
   * Captures `animationstart`/`animationend` on the named selection toolbar and
   * triggers the scroll flip on the first enter `animationstart` (before the
   * 220 ms enter motion ends) so the placement-flip suppression guard is
   * exercised independently of `animationend`.
   */
  async watchEnterAnimations(
    browser: Browser,
    options: { flipParagraphIndex: number },
  ): Promise<{
    read(): Promise<{
      found: boolean;
      enterCount: number;
      exitCount: number;
      enterEnded: boolean;
      enterSettled: boolean;
      flippedBeforeEnterEnded: boolean;
      initialAbove: boolean | null;
    }>;
    stop(): Promise<void>;
  }> {
    await browser.evaluate(
      ({ hostSelector, paragraphIndex }) => {
        const uiHost = document.querySelector(hostSelector);
        const shadow = uiHost?.shadowRoot;
        if (!shadow) {
          throw new Error(`Expected shadow root on ${hostSelector}`);
        }
        const isNamedToolbar = (el: EventTarget | null): el is HTMLElement =>
          el instanceof HTMLElement &&
          el.getAttribute("role") === "toolbar" &&
          el.getAttribute("aria-label") === "Highlight selection actions";

        const state = {
          found: false,
          enterCount: 0,
          exitCount: 0,
          enterEnded: false,
          enterSettled: false,
          flippedBeforeEnterEnded: false,
          initialAbove: null as boolean | null,
        };
        const controller = new AbortController();
        let observer: MutationObserver | null = null;
        let enterAnimation: Animation | undefined;

        const checkFlip = (toolbar: HTMLElement) => {
          if (
            state.initialAbove === null ||
            state.flippedBeforeEnterEnded ||
            state.exitCount > 0 ||
            !toolbar.isConnected
          ) {
            return;
          }
          const p = document.querySelectorAll("main p")[paragraphIndex];
          if (!p) return;
          const nowAbove =
            toolbar.getBoundingClientRect().top < p.getBoundingClientRect().top;
          if (nowAbove !== state.initialAbove && !state.enterEnded) {
            state.flippedBeforeEnterEnded = true;
            enterAnimation?.play();
          }
        };

        shadow.addEventListener(
          "animationstart",
          (event) => {
            if (!isNamedToolbar(event.target)) return;
            const toolbar = event.target;
            state.found = true;
            const name = (event as AnimationEvent).animationName;
            if (name.includes("exit")) {
              // The toolbar from before can still start to close.
              if (state.enterCount > 0) state.exitCount += 1;
              return;
            }
            if (!name.includes("enter")) {
              return;
            }
            state.enterCount += 1;
            if (state.enterCount !== 1) return;
            const p = document.querySelectorAll("main p")[paragraphIndex];
            if (!p) return;
            const pRect = p.getBoundingClientRect();
            state.initialAbove =
              toolbar.getBoundingClientRect().top < pRect.top;
            observer = new MutationObserver(() => checkFlip(toolbar));
            observer.observe(toolbar, {
              attributes: true,
              attributeFilter: ["style", "data-placement"],
            });
            // The animation waits for the flip. A slow machine needs longer
            // than its 220 ms to move the toolbar.
            enterAnimation = toolbar
              .getAnimations()
              .find(
                (animation) =>
                  (animation as CSSAnimation).animationName === name,
              );
            enterAnimation?.pause();
            const targetY =
              window.scrollY +
              pRect.top -
              (state.initialAbove ? 12 : window.innerHeight - 36);
            // The page has smooth scrolling.
            window.scrollTo({
              top: Math.max(0, targetY),
              behavior: "instant",
            });
          },
          { capture: true, signal: controller.signal },
        );

        shadow.addEventListener(
          "animationend",
          (event) => {
            if (!isNamedToolbar(event.target)) return;
            if ((event as AnimationEvent).animationName.includes("enter")) {
              checkFlip(event.target);
              state.enterEnded = true;
              state.enterSettled = true;
            }
          },
          { capture: true, signal: controller.signal },
        );

        shadow.addEventListener(
          "animationcancel",
          (event) => {
            if (!isNamedToolbar(event.target)) return;
            if ((event as AnimationEvent).animationName.includes("enter")) {
              checkFlip(event.target);
              state.enterSettled = true;
            }
          },
          { capture: true, signal: controller.signal },
        );

        (
          window as unknown as {
            __memexToolbarAnimWatch?: {
              state: typeof state;
              stop(): void;
            };
          }
        ).__memexToolbarAnimWatch = {
          state,
          stop: () => {
            controller.abort();
            observer?.disconnect();
          },
        };
        return true;
      },
      {
        hostSelector: IN_PAGE_UI_HOST_SELECTOR,
        paragraphIndex: options.flipParagraphIndex,
      },
    );

    return {
      read: () =>
        browser.evaluate(() => {
          const watch = (
            window as unknown as {
              __memexToolbarAnimWatch?: {
                state: {
                  found: boolean;
                  enterCount: number;
                  exitCount: number;
                  enterEnded: boolean;
                  enterSettled: boolean;
                  flippedBeforeEnterEnded: boolean;
                  initialAbove: boolean | null;
                };
              };
            }
          ).__memexToolbarAnimWatch;
          if (!watch) throw new Error("Toolbar animation watch not started");
          return watch.state;
        }),
      stop: async () => {
        await browser.evaluate(() => {
          const holder = window as unknown as {
            __memexToolbarAnimWatch?: { stop(): void };
          };
          holder.__memexToolbarAnimWatch?.stop();
          delete holder.__memexToolbarAnimWatch;
          return true;
        });
      },
    };
  }
}
