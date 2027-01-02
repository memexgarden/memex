import type { Browser } from "@e2e-dev/web";
import type { Locator } from "e2e";
import { waitFor } from "../extension/cdp.ts";
import { IN_PAGE_UI_HOST_SELECTOR } from "../extension/in-page-ui.ts";

/**
 * The extension's action ribbon on a website: the corner trigger "Open
 * Memex actions" and the row of actions it turns into on hover, plus the
 * page-delete confirmation it opens. Build it on `extension.inPage(browser)`.
 * Locates by role and name only; never asserts.
 */
export class ExtensionRibbonPageObject {
  /** The corner trigger; hovering it swaps it for the ribbon. */
  readonly trigger: Locator;
  readonly savePage: Locator;
  /** Takes the place of "Save Page" after a failed save. */
  readonly retrySavingPage: Locator;
  /** Takes the place of "Save Page" once the page is saved; a click asks to delete it. */
  readonly saved: Locator;
  /** "Add Tags", or "Add Tags (n)" once the page has tags. */
  readonly addTags: Locator;
  readonly search: Locator;
  readonly ask: Locator;
  /** "Notes", or "Notes (n)" once the page has notes. */
  readonly notes: Locator;
  readonly blockSite: Locator;
  readonly settingsAndHelp: Locator;
  readonly hideForSession: Locator;
  readonly deletePageDialog: Locator;
  readonly confirmDeletePage: Locator;
  readonly cancelDeletePage: Locator;
  /** The notification a failed save shows ("Error saving page: …"). */
  readonly saveError: Locator;
  /** The notification that a new order of the actions was not saved. */
  readonly orderSaveError: Locator;

  constructor(
    readonly inPage: Locator,
    private readonly browser: Browser,
  ) {
    this.trigger = inPage.getByRole("button", "Open Memex actions");
    this.savePage = inPage.getByRole("button", {
      name: "Save Page",
      exact: true,
    });
    this.retrySavingPage = inPage.getByRole("button", "Retry saving page");
    this.saved = inPage.getByRole("button", { name: "Saved", exact: true });
    this.addTags = inPage.getByRole("button", {
      name: /^Add Tags( \(\d+\))?$/,
    });
    this.search = inPage.getByRole("button", {
      name: "Search",
      exact: true,
    });
    this.ask = inPage.getByRole("button", { name: "Ask", exact: true });
    this.notes = inPage.getByRole("button", { name: /^Notes( \(\d+\))?$/ });
    this.blockSite = inPage.getByRole("button", "Block this site");
    this.settingsAndHelp = inPage.getByRole("button", "Settings & help");
    this.hideForSession = inPage.getByRole(
      "button",
      "Hide Memex for this session",
    );
    this.deletePageDialog = inPage.getByRole(
      "alertdialog",
      "Delete page and all notes",
    );
    this.confirmDeletePage = this.deletePageDialog.getByRole("button", {
      name: "Delete",
      exact: true,
    });
    this.cancelDeletePage = this.deletePageDialog.getByRole("button", {
      name: "Cancel",
      exact: true,
    });
    this.saveError = inPage
      .getByRole("region", "Notifications")
      .getByRole("dialog", /^Error saving page:/);
    this.orderSaveError = inPage
      .getByRole("region", "Notifications")
      .getByRole("dialog", "Could not save the order of the buttons.");
  }

  /** Approach the corner without hovering the button, which would open the ribbon. */
  async reveal(): Promise<void> {
    await this.wake();
    await this.trigger.waitFor({ state: "attached" });
    const box = await this.trigger.boundingBox();
    if (!box) throw new Error("The corner trigger has no box");
    const height = await this.browser.evaluate(() => window.innerHeight);
    const distance = Math.max(50, height * 0.08);
    await this.browser.mouse.move(
      box.x + box.width / 2,
      box.y < height / 2 ? distance : height - distance,
    );
    await this.trigger.waitFor({ state: "visible" });
  }

  /**
   * A page where Memex sleeps has no trigger. The pointer in its corner loads
   * it, at the bottom of the window or, by a setting, at the top.
   */
  private async wake(): Promise<void> {
    for (const position of ["bottom", "top"] as const) {
      const hasUi = await this.browser.evaluate(
        (host: string) => document.querySelector(host) !== null,
        IN_PAGE_UI_HOST_SELECTOR,
      );
      if (hasUi) return;
      await this.moveToCorner(position);
    }
  }

  /**
   * What a person sees of the corner trigger. Null until it is fully visible
   * and at rest: it slides and turns into place. A role locator gives no
   * colors, so this reads the element with the accessible name of `trigger`.
   */
  triggerLook() {
    return this.browser.evaluate(() => {
      const buttons = Array.from(document.documentElement.children).flatMap(
        (host) => [
          ...(host.shadowRoot?.querySelectorAll(
            '[aria-label="Open Memex actions"]',
          ) ?? []),
        ],
      );
      // The site shell and the full in-page UI replace each other.
      const button = buttons.length === 1 ? buttons[0] : null;
      const frame = button?.parentElement;
      const logo = button?.querySelector('[aria-hidden="true"]');
      if (!button || !frame || !logo) return null;
      for (let part: Element | null = button; part; part = part.parentElement) {
        // An animation counts from its start, so also during its delay.
        if (part.getAnimations().length > 0) return null;
        if (getComputedStyle(part).opacity !== "1") return null;
      }
      // The browser writes a color in the notation of its style sheet.
      const context = new OffscreenCanvas(1, 1).getContext("2d");
      const toPixel = (color: string) => {
        if (!context) throw new Error("No canvas to read a color");
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      };
      const box = (element: Element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return [x, y, width, height].map((value) => Math.round(value * 2) / 2);
      };
      const frameStyle = getComputedStyle(frame);
      const tintStyle = getComputedStyle(frame, "::before");
      return {
        frame: box(frame),
        button: box(button),
        logo: box(logo),
        surface: toPixel(frameStyle.backgroundColor),
        border: toPixel(frameStyle.borderTopColor),
        borderWidth: [parseFloat(frameStyle.borderTopWidth)],
        tint:
          tintStyle.content === "none"
            ? null
            : toPixel(tintStyle.backgroundColor),
        ink: toPixel(getComputedStyle(logo).color),
      };
    });
  }

  /**
   * Moves the pointer into the corner that brings the trigger up, which loads
   * the in-page UI, but not yet onto the trigger.
   */
  async approachCorner(): Promise<void> {
    await this.moveToCorner();
    await this.trigger.waitFor({ state: "visible" });
  }

  /** Does not wait for the trigger, which a page where Memex sleeps has not. */
  async moveToCorner(position: "bottom" | "top" = "bottom"): Promise<void> {
    const { width, height } = await this.browser.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    await this.browser.mouse.move(
      width * 0.87,
      height * (position === "bottom" ? 0.86 : 0.14),
    );
  }

  personalNotes(count: number): Locator {
    return this.trigger.getByLabel(`Personal notes (${count})`, {
      exact: true,
    });
  }

  sharedNotes(count: number): Locator {
    return this.trigger.getByLabel(`Shared notes (${count})`, {
      exact: true,
    });
  }

  tags(count: number): Locator {
    return this.trigger.getByLabel(`Tags (${count})`, { exact: true });
  }

  tagsWithCount(count: number): Locator {
    return this.inPage.getByRole("button", {
      name: `Add Tags (${count})`,
      exact: true,
    });
  }

  /** "Notes (n)": the notes action once the page has n notes. */
  notesWithCount(count: number): Locator {
    return this.inPage.getByRole("button", {
      name: `Notes (${count})`,
      exact: true,
    });
  }

  /** The button still slides and turns after it becomes visible. */
  async revealSettled(): Promise<void> {
    await this.reveal();
    await waitFor(
      "the corner button to settle",
      () => this.triggerLook(),
      10_000,
    );
  }

  /** A moving button can slide out from under a stationary pointer. */
  async openWhenSettled(): Promise<void> {
    await this.revealSettled();
    await this.open();
  }

  /**
   * Opens the ribbon the way a person does: by moving the pointer onto the
   * corner trigger. (A tap is not possible: the hover replaces the trigger.)
   */
  async open(): Promise<void> {
    // Hidden, the trigger ignores the pointer, so a jump onto it never hovers it.
    await this.reveal();
    const box = await this.trigger.boundingBox();
    if (!box) {
      throw new Error('The "Open Memex actions" trigger has no box');
    }
    await this.browser.mouse.move(
      box.x + box.width / 2,
      box.y + box.height / 2,
    );
    try {
      await this.savePage.or(this.retrySavingPage).or(this.saved).waitFor({
        state: "visible",
        timeout: 5_000,
      });
    } catch (cause) {
      throw new Error(
        'None of "Save Page", "Retry saving page" and "Saved" was visible within 5 seconds of hovering over "Open Memex actions".',
        { cause },
      );
    }
  }

  /** While the auto-highlighter is on, the ribbon shows only its switch. */
  get deactivateAutoHighlighter(): Locator {
    return this.inPage.getByRole("switch", "Deactivate auto-highlighter");
  }

  /**
   * Turns the auto-highlighter on or off with its shortcut: the highlight
   * shortcut pressed twice while its modifier stays down (Alt+H, H), with
   * no text selected.
   */
  async toggleAutoHighlighterByShortcut(): Promise<void> {
    await this.browser.keyboard.down("Alt");
    try {
      await this.browser.keyboard.press("h");
      await this.browser.keyboard.press("h");
    } finally {
      await this.browser.keyboard.up("Alt");
    }
  }

  /**
   * While the auto-highlighter is on, its control ("Auto-Highlighter" with
   * the switch) stays in the ribbon's place without a hover.
   */
  async openAutoHighlighterControls(): Promise<void> {
    await this.deactivateAutoHighlighter.waitFor({ state: "visible" });
  }

  /** Opens the colors of the auto-highlighter, beside its switch. */
  get autoHighlighterColors(): Locator {
    return this.inPage.getByRole("button", "Open highlight colors");
  }

  /** A color of the open list by its label. The chosen one is pressed. */
  autoHighlighterColor(label: string): Locator {
    return this.inPage.getByRole("button", {
      name: new RegExp(`^${label}\\b`),
    });
  }

  /** Whether `first` is left of `second` in the ribbon. */
  async isBefore(first: Locator, second: Locator): Promise<boolean> {
    const [a, b] = await this.actionBoxes(first, second);
    return a.x < b.x;
  }

  /** Drags an action past the left edge of `target`, a place before it. */
  async dragBefore(action: Locator, target: Locator): Promise<void> {
    const [from, to] = await this.actionBoxes(action, target);
    const y = from.y + from.height / 2;
    await this.browser.mouse.move(from.x + from.width / 2, y);
    await this.browser.mouse.down();
    await this.browser.mouse.move(to.x + to.width / 2, y);
    await this.browser.mouse.move(to.x + 2, y);
    await this.browser.mouse.up();
  }

  private async actionBoxes(first: Locator, second: Locator) {
    const [a, b] = [await first.boundingBox(), await second.boundingBox()];
    if (!a || !b) throw new Error("An action of the ribbon has no box");
    return [a, b] as const;
  }

  /** Moves the pointer off the ribbon onto the page. */
  async leave(): Promise<void> {
    await this.browser.mouse.move(20, 400);
  }

  /**
   * Shift+click on "Ask": opens the chat composer with the page as its
   * reference instead of summarising the page at once.
   */
  async askWithShift(): Promise<void> {
    await this.browser.keyboard.down("Shift");
    try {
      await this.ask.tap();
    } finally {
      await this.browser.keyboard.up("Shift");
    }
  }

  /** Shift+click on "Save Page": the "save all tabs of this window" overlay. */
  async openSaveAllTabs(): Promise<void> {
    await this.browser.keyboard.down("Shift");
    try {
      await this.savePage.tap();
    } finally {
      await this.browser.keyboard.up("Shift");
    }
  }

  /** Shift+click on "Add Tags": the auto-tagging rules instead of the tag picker. */
  async openAutoTaggingRules(): Promise<void> {
    await this.browser.keyboard.down("Shift");
    try {
      await this.addTags.tap();
    } finally {
      await this.browser.keyboard.up("Shift");
    }
  }
}
