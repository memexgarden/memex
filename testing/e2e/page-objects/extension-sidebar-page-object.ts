import type { Browser } from "@e2e-dev/web";
import type { Locator } from "e2e";
import { measure } from "../evidence-image.ts";
import { waitFor } from "../extension/cdp.ts";
import { IN_PAGE_UI_HOST_SELECTOR } from "../extension/in-page-ui.ts";
import type { SidebarLayoutName } from "./extension-floating-panel-page-object.ts";

type SlideWindow = { hasNotesInSlide?: boolean };

/**
 * The extension's in-page sidebar on a website, inside the content script's
 * shadow root. Build it on `extension.inPage(browser)` so every query stays
 * inside the extension's UI. Open it with the Alt+N shortcut ("Show notes")
 * after `extension.openWebsite`. Locates by role and label only; never
 * asserts.
 */
export class ExtensionSidebarPageObject {
  readonly actions: Locator;
  readonly savePage: Locator;
  readonly retrySavingPage: Locator;
  /** Takes the place of "Save page" once the page is saved. */
  readonly deleteSavedPage: Locator;
  readonly tagPage: Locator;
  readonly showNotes: Locator;
  readonly closeSidebar: Locator;
  readonly noteEditor: Locator;
  readonly saveNote: Locator;
  /** Shown while the active server is too old. */
  readonly serverUpdateNotice: Locator;
  readonly updateServer: Locator;

  constructor(readonly inPage: Locator) {
    this.actions = inPage.getByRole("navigation", "Dashboard actions");
    this.retrySavingPage = this.actions.getByRole(
      "button",
      "Retry saving page",
    );
    this.savePage = this.actions.getByRole("button", "Save page");
    this.deleteSavedPage = this.actions.getByRole("button", "Delete");
    this.tagPage = this.actions.getByRole("button", "Tag page");
    this.showNotes = this.actions.getByRole("button", "Show notes");
    this.closeSidebar = this.actions.getByRole("button", "Close sidebar");
    this.noteEditor = inPage.getByRole("textbox", "Note editor");
    this.saveNote = inPage.getByRole("button", "Save note");
    this.serverUpdateNotice = inPage.getByText("Server update required");
    this.updateServer = inPage.getByRole("button", "Update server…");
  }

  async logOut(): Promise<void> {
    await this.actions
      .getByRole("button", { name: "Open account menu", exact: true })
      .click();
    await this.inPage
      .getByRole("menuitem", { name: "Log out", exact: true })
      .click();
  }

  /** A click on the page beside the docked sidebar, which closes the sidebar. */
  async clickOutside(): Promise<void> {
    // The layer over the page has the name of the button in the rail. Without
    // the layer, the first button would be the one in the rail.
    const buttons = this.inPage.getByRole("button", {
      name: "Close sidebar",
      exact: true,
    });
    await buttons.nth(1).waitFor({ state: "attached" });
    await buttons.first().tap();
  }

  /** Types a note on the current page in the notes view and saves it. */
  async addNote(text: string): Promise<void> {
    await this.noteEditor.tap();
    await this.noteEditor.pressSequentially(text);
    await this.saveNote.tap();
  }

  /** A toast in the extension's notification area, such as a save error. */
  get notification(): Locator {
    return this.inPage
      .getByRole("region", "Notifications")
      .getByRole("dialog")
      .first();
  }

  notificationNamed(message: string): Locator {
    return this.inPage
      .getByRole("region", "Notifications")
      .getByRole("dialog", message);
  }

  /**
   * Waits until `ready` (a read of the expected result) is true or the
   * extension shows an error toast, whichever comes first, and throws with
   * the toast's text in the second case, like `waitForFinishedAnswers` of
   * the sidebar chat. After `timeoutMs` it returns without throwing: the
   * scenario's own assertion that follows decides the outcome.
   */
  async waitForResultOrNotification(
    waiting: string,
    ready: () => Promise<boolean>,
    timeoutMs: number,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await ready()) return;
      if (await this.notification.isVisible()) {
        const text = (await this.notification.textContent())?.trim();
        throw new Error(
          `The extension showed an error while waiting for ${waiting}: ${text || "(empty toast)"}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }

  /**
   * Like `waitForResultOrNotification`, but polls with short progressive
   * backoff (100-250 ms) so fast results and error toasts settle quickly.
   */
  async waitForResultOrNotificationWithBackoff(
    waiting: string,
    ready: () => Promise<boolean>,
    timeoutMs: number,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let delayMs = 100;
    while (Date.now() < deadline) {
      if (await ready()) return;
      if (await this.notification.isVisible()) {
        const text = (await this.notification.textContent())?.trim();
        throw new Error(
          `The extension showed an error while waiting for ${waiting}: ${text || "(empty toast)"}`,
        );
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(delayMs, remainingMs)),
      );
      delayMs = Math.min(delayMs + 50, 250);
    }
  }

  /** The save action once the page is saved ("Saved"). */
  get saved(): Locator {
    return this.actions.getByRole("button", { name: "Saved", exact: true });
  }

  /**
   * "Sidebar layout: <current layout>" in the rail: opens the layout menu (radio rows "Side
   * by side", "Sidebar overlay", "Floating"; `aria-checked` marks the
   * current one). It replaced the old side-by-side / overlay toggle.
   */
  get layout(): Locator {
    return this.actions.getByRole("button", { name: /^Sidebar layout: / });
  }

  /** A row of the layout menu that "Sidebar layout" opens. */
  layoutOption(name: SidebarLayoutName): Locator {
    return this.inPage
      .getByRole("menu", { name: "Sidebar layout", exact: true })
      .getByRole("menuitemradio", { name, exact: true });
  }

  async chooseLayout(name: SidebarLayoutName): Promise<void> {
    await this.layout.tap();
    await this.layoutOption(name).tap();
  }

  /** Opens the Settings dialog from the sidebar. */
  get settings(): Locator {
    return this.actions.getByRole("button", {
      name: "Settings",
      exact: true,
    });
  }

  /** The handle on the sidebar's left edge that changes its width. */
  get resizeHandle(): Locator {
    return this.inPage.getByRole("separator", "Resize sidebar");
  }

  /** The docked sidebar slides in, and until its end each box is another one. */
  async waitForSlideEnd(browser: Browser): Promise<void> {
    await waitFor(
      "the end of the sidebar's slide",
      async () =>
        (await browser.evaluate((hostSelector) => {
          const frame = document
            .querySelector(hostSelector)
            ?.shadowRoot?.querySelector("[data-sidebar-layout]:not([inert])");
          const column = frame?.lastElementChild;
          if (!frame || !column) return false;
          const edges = [frame, column].map((element) =>
            element.getBoundingClientRect(),
          );
          return Math.abs(edges[0].right - edges[1].right) < 0.5;
        }, IN_PAGE_UI_HOST_SELECTOR)) || undefined,
      10_000,
    );
  }

  /**
   * Closes the docked sidebar, and tells whether its notes are still in it
   * when it starts to slide out.
   */
  async closeAndSeeNotesLeave(browser: Browser): Promise<boolean> {
    await browser.evaluate((hostSelector) => {
      const root = document.querySelector(hostSelector)?.shadowRoot;
      if (!root) throw new Error("No sidebar is open");
      root.addEventListener("transitionrun", (event) => {
        const { propertyName, target } = event as TransitionEvent;
        const frame = (target as Element).closest("[data-sidebar-layout]");
        if (propertyName !== "translate" || !frame) return;
        (window as unknown as SlideWindow).hasNotesInSlide ??=
          root
            .querySelector('[aria-label="Note editor"]')
            ?.checkVisibility() === true;
      });
      return null;
    }, IN_PAGE_UI_HOST_SELECTOR);
    await this.closeSidebar.tap();
    return waitFor(
      "the slide of the sidebar",
      () =>
        browser.evaluate(
          () => (window as unknown as SlideWindow).hasNotesInSlide ?? null,
        ),
      10_000,
    );
  }

  /** Drags the resize handle `dx` pixels (negative: wider sidebar). */
  async dragResizeHandle(browser: Browser, dx: number): Promise<void> {
    await this.waitForSlideEnd(browser);
    const box = await this.resizeHandle.boundingBox();
    if (!box) {
      throw new Error("The sidebar resize handle has no box");
    }
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await browser.mouse.move(x, y);
    await browser.mouse.down();
    await browser.mouse.move(x + dx / 2, y);
    await browser.mouse.move(x + dx, y);
    await browser.mouse.up();
  }

  /** The sidebar's library view (search over the person's saved items). */
  get myLibrary(): Locator {
    return this.actions.getByRole("button", "My Library");
  }

  /** The search field of the library view. */
  get librarySearch(): Locator {
    return this.inPage.getByRole("textbox", { name: "Search", exact: true });
  }

  /** In the notice that an old tab shows after an update of the extension. */
  get enableAutoMode(): Locator {
    return this.inPage.getByRole("button", "Enable Auto Mode");
  }

  /** In the card that asks for the permission for automatic updates. */
  get grantUpdatePermission(): Locator {
    return this.inPage.getByRole("button", "Grant Permission");
  }

  /** A saved page in the library view. */
  libraryCard(title: string): Locator {
    return this.inPage.getByRole("article", { name: title, exact: true });
  }

  /**
   * Opens the notes of a page from its card in the library view. The button is
   * named "Comment" while the library has only highlights of the page.
   */
  async openLibraryCardNotes(title: string): Promise<void> {
    const card = this.libraryCard(title);
    await card.hover();
    await card.getByRole("button", { name: /^(View Notes|Comment)$/ }).click();
  }

  /** The highlight in a note: a click goes to it on its page. */
  highlightInNote(quote: string): Locator {
    return this.note(quote).getByRole("button", {
      name: "Open text reference",
      exact: true,
    });
  }

  /** On a note that could not be saved. */
  get retrySavingNote(): Locator {
    return this.inPage.getByRole("button", "Retry saving note");
  }

  noteTime(text: string, endpoint: "start" | "end", time: string): Locator {
    return this.note(text)
      .getByText(text, { exact: false })
      .getByRole("button", {
        name: `Jump to ${endpoint} time ${time}`,
        exact: true,
      });
  }

  /** A note in the sidebar's notes list, by (part of) its text. */
  note(text: string): Locator {
    return this.inPage.getByRole("article").filter({ hasText: text });
  }

  /**
   * Types into the note editor that is already open (for example after
   * "Note" on a selection, which puts the quote in it) and saves the note.
   */
  async writeAndSaveNote(text: string): Promise<void> {
    await this.noteEditor.pressSequentially(text);
    await this.saveNote.tap();
  }
  /** "Ask AI" in the sidebar actions. */
  get askAI(): Locator {
    return this.actions.getByRole("button", { name: "Ask AI", exact: true });
  }

  /**
   * Opens the sidebar chat without asking anything: Shift with "Ask AI"
   * opens the composer instead of summarising the page at once.
   */
  async openChatWithoutAsking(): Promise<void> {
    await this.askAI.click({ modifiers: ["Shift"] });
  }

  /** "Change theme" in the sidebar actions (opens the theme choices). */
  get changeTheme(): Locator {
    return this.actions.getByRole("button", {
      name: "Change theme",
      exact: true,
    });
  }

  /**
   * A choice in the "Theme preference" group that "Change theme" opens:
   * "Light theme", "Dark theme" or "System theme" (pressed when chosen).
   */
  themeChoice(name: "Light theme" | "Dark theme" | "System theme"): Locator {
    return this.inPage
      .getByRole("group", { name: "Theme preference", exact: true })
      .getByRole("button", { name, exact: true });
  }

  get notesTitle(): Locator {
    return this.inPage.getByRole("heading", { name: "Notes", exact: true });
  }

  /** The number beside the "Notes" title. */
  notesCount(count: number): Locator {
    return this.inPage.getByLabel(`${count} notes on this page`, {
      exact: true,
    });
  }

  get exportNotes(): Locator {
    return this.inPage.getByRole("button", { name: "Export", exact: true });
  }

  /**
   * How far, in CSS pixels, the notes header's title starts after the left
   * edge of the note with `noteText`, and how far "Export" ends before its
   * right edge: the header and the notes share the sidebar's width.
   */
  async headerInsets(
    browser: Browser,
    noteText: string,
  ): Promise<{ title: number; export: number }> {
    await this.waitForSlideEnd(browser);
    const [card, title, exportButton] = await Promise.all([
      this.note(noteText).boundingBox(),
      this.notesTitle.boundingBox(),
      this.exportNotes.boundingBox(),
    ]);
    if (!card || !title || !exportButton) {
      throw new Error("The notes header or the note has no box");
    }
    return {
      title: title.x - card.x,
      export: card.x + card.width - (exportButton.x + exportButton.width),
    };
  }

  /** Picks an entry of the open actions menu of a note. */
  async chooseNoteAction(name: string): Promise<void> {
    await this.inPage
      .getByRole("menuitem", { name: new RegExp(`^${name}`) })
      .click();
  }

  private async openNoteActions(text: string): Promise<void> {
    await this.note(text).hover();
    await this.note(text)
      .getByRole("button", { name: "Actions", exact: true })
      .click();
  }

  /** Opens a saved note for a change and gives its editor. */
  async editNote(text: string): Promise<Locator> {
    await this.openNoteActions(text);
    await this.chooseNoteAction("Edit");
    return this.note(text).getByRole("textbox", "Note editor");
  }

  async saveNoteChange(text: string): Promise<void> {
    await this.note(text)
      .getByRole("button", { name: "Save note", exact: true })
      .click();
  }

  async deleteNote(text: string): Promise<void> {
    await this.openNoteActions(text);
    await this.chooseNoteAction("Delete");
    await this.inPage
      .getByRole("alertdialog", { name: "Delete note", exact: true })
      .getByRole("button", { name: "Delete", exact: true })
      .click();
  }

  /** The space, in CSS pixels, between a note's quote box and the edges of its card. */
  async spaceAroundQuote(
    quoteStart: string,
  ): Promise<{ above: number; below: number }> {
    const [card, quote] = await Promise.all([
      this.note(quoteStart).boundingBox(),
      this.highlightInNote(quoteStart).boundingBox(),
    ]);
    if (!card || !quote) throw new Error("The note or its quote has no box");
    return {
      above: quote.y - card.y,
      below: card.y + card.height - (quote.y + quote.height),
    };
  }

  /**
   * Where, in CSS pixels, the text of the "Notes" title and of the note
   * editor starts: the left edge of each box plus its left padding.
   */
  async textStarts(
    browser: Browser,
  ): Promise<{ title: number; editor: number }> {
    await this.waitForSlideEnd(browser);
    const [title, editor] = await Promise.all(
      [this.notesTitle, this.noteEditor].map(async (locator) => {
        const box = await locator.boundingBox();
        if (!box) throw new Error("The Notes title or the editor has no box");
        const { text } = await measure(browser, { text: box });
        return text!.box.x + Number.parseFloat(text!.padding.split(" ")[3]!);
      }),
    );
    return { title: title!, editor: editor! };
  }

  /**
   * How far, in CSS pixels, the quoted words `quoteStart` of a note's
   * highlight start after the left edge of the quote's box (its "Open text
   * reference" button covers the whole box).
   */
  async quoteTextInset(browser: Browser, quoteStart: string): Promise<number> {
    await this.waitForSlideEnd(browser);
    const note = this.note(quoteStart);
    const [reference, text] = await Promise.all([
      note
        .getByRole("button", {
          name: "Open text reference",
          exact: true,
        })
        .boundingBox(),
      note.getByText(quoteStart, { exact: false }).first().boundingBox(),
    ]);
    if (!reference || !text) {
      throw new Error("The note has no quote box or quote text");
    }
    return text.x - reference.x;
  }
}
