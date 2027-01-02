import type { Device } from "@e2e-dev/mobile";
import { expect, type Locator, type Screen } from "e2e";
import { platform } from "../../mobile/fixtures.ts";

/**
 * The in-app browser: the third-party page in its own WebView, the shared
 * phone frame's top bar ("Page navigation": Back, title pill, "More") and
 * bottom bar (Save Page on unsaved pages, Ask, Notes, Tags and Search),
 * the selection toolbar and the sidebar sheet.
 */
export class InAppBrowserPageObject {
  readonly #screen: Screen;
  readonly #device: Device;

  constructor(screen: Screen, device: Device) {
    this.#screen = screen;
    this.#device = device;
  }

  /** The page's WebView, named by the page's document title. */
  page(documentTitle: string): Locator {
    // iOS 27 WebKit can drop the title from the outer web-view node after a
    // sheet closes while keeping it in the reader's Page navigation header.
    return this.#device
      .locator(`role=webview label=${JSON.stringify(documentTitle)}`)
      .or(
        this.#device
          .locator('role=other label="Page navigation, navigation"')
          .getByText(documentTitle, { exact: true }),
      )
      .first();
  }

  /** A web dialog on Android. WebView 145 reports each one as an alert dialog. */
  #dialog(name: string): Locator {
    return this.#screen
      .getByRole("dialog", { name, exact: true })
      .or(
        this.#device.locator(`role=alertdialog label=${JSON.stringify(name)}`),
      );
  }

  /** A link in the page, by its text. iOS exposes links as `link`; Android WebView exposes them as `group`. */
  pageLink(text: string): Locator {
    return this.#screen
      .getByRole("link", text)
      .or(this.#screen.getByRole("group", text));
  }

  /** Text the page itself shows. */
  pageText(text: string | RegExp): Locator {
    return this.#screen.getByText(text);
  }

  get backButton(): Locator {
    return this.#screen.getByRole("button", "Back");
  }

  get savePageButton(): Locator {
    return this.#screen.getByRole("button", { name: "Save Page", exact: true });
  }

  get savedButton(): Locator {
    return this.#screen.getByRole("button", "Saved");
  }

  panelButton(name: "Ask" | "Notes" | "Search" | "More"): Locator {
    // Memex's bars are injected after the page, so a host page's own "Search"
    // button precedes Memex's footer button in the accessibility tree.
    return this.#screen.getByRole("button", { name, exact: true }).last();
  }

  get searchModeButton(): Locator {
    // iOS WebKit exposes a button that opens a menu as other "Search mode".
    return this.#screen
      .getByRole("button", { name: "Search mode", exact: true })
      .or(this.#device.locator('role=other label="Search mode"'))
      .last();
  }

  get moreSheet(): Locator {
    // iOS WebKit exposes role="dialog" aria-label="More" as other "More, web
    // dialog", or "web dialogue" on a simulator set to British spelling.
    return this.#dialog("More")
      .or(this.#device.locator('role=other label="More, web dialog"').last())
      .or(this.#device.locator('role=other label="More, web dialogue"').last());
  }

  get chatPanel(): Locator {
    return this.#screen
      .getByRole("textbox", "Chat message")
      .or(this.exactText("Connect your AI to ask questions"))
      .or(this.exactText("Connect your AI to continue"));
  }

  get panelSearchField(): Locator {
    // Android WebView exposes the search input by placeholder rather than
    // aria-label, and UIAutomator still includes the covered dashboard
    // WebView's Search input, so scope the placeholder fallback to the sheet.
    return this.#screen
      .getByRole("textbox", {
        name: "Search",
        exact: true,
      })
      .or(this.#dialog("Memex").getByPlaceholder("Search"));
  }

  get notesButton(): Locator {
    return this.#screen.getByRole("button", "Notes");
  }

  get addTagsButton(): Locator {
    return this.#screen.getByRole("button", "Add Tags");
  }

  /** The tooltip a text selection opens. */
  get highlightButton(): Locator {
    return this.#screen.getByRole("button", "Highlight");
  }

  get copySelectionButton(): Locator {
    return this.#screen.getByRole("button", { name: "Copy", exact: true });
  }

  async openSelectionOptions(): Promise<void> {
    await this.#screen
      .getByRole("button", {
        name: "Open highlight tooltip options",
        exact: true,
      })
      .tap();
  }

  selectionOption(name: string): Locator {
    return platform === "ios"
      ? this.#screen.getByRole("menuitem", { name, exact: true })
      : this.exactText(name);
  }

  /** Closes the selection options with a tap on the page above the sheet. */
  async closeSelectionOptions(): Promise<void> {
    const switchBox = await this.systemTooltipSwitch.boundingBox();
    if (!switchBox) throw new Error("The selection options are not open.");
    await this.#screen.tapAt({ x: switchBox.x + 40, y: switchBox.y / 2 });
    await expect(this.systemTooltipSwitch).toBeHidden();
  }

  /** In the selection options and in the "…" menu of the reader. */
  get systemTooltipSwitch(): Locator {
    return this.#screen.getByRole("switch", {
      name: "Enable system tooltip",
      exact: true,
    });
  }

  /** An action of the phone's own menu, not of Memex's selection toolbar. */
  systemEditAction(name: "Cut" | "Copy" | "Paste"): Locator {
    return platform === "ios"
      ? this.selectionOption(name)
      : this.#device.locator(
          `id="android:id/floating_toolbar_menu_item_text" label=${JSON.stringify(name)}`,
        );
  }

  get systemCopy(): Locator {
    return this.systemEditAction("Copy");
  }

  /**
   * Android draws this menu in a window above the app. The driver compares it
   * with the app's window below and refuses a tap as covered, so the tap goes
   * to the place where the action shows.
   */
  async tapSystemEditAction(name: "Cut" | "Copy" | "Paste"): Promise<void> {
    const action = this.systemEditAction(name);
    if (platform === "ios") return action.tap();
    await expect(action).toBeVisible();
    const box = await action.boundingBox();
    if (!box) throw new Error(`The phone's menu has no ${name}.`);
    await this.#screen.tapAt({
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
    });
  }

  get nativeSelectionActions(): Locator {
    return this.#screen.getByRole("menuitem");
  }

  /** Selects the word under a long press, as a reader does. */
  async selectWordIn(text: string): Promise<void> {
    await this.pageText(text).longPress();
  }

  /** Wikipedia's own search button. It comes before Memex's footer button. */
  get wikipediaSearchButton(): Locator {
    return this.#screen
      .getByRole("button", { name: "Search", exact: true })
      .first();
  }

  /** Android WebView adds the title with the keyboard shortcut to its placeholder. */
  get wikipediaSearchField(): Locator {
    return this.#screen
      .getByRole("textbox", "Search Wikipedia")
      .or(this.#screen.getByPlaceholder(/^Search Wikipedia/));
  }

  /** The room between Memex's top bar and Wikipedia's search field. */
  async wikipediaSearchClearance(): Promise<number> {
    const [back, field] = await Promise.all([
      this.backButton.boundingBox(),
      this.wikipediaSearchField.boundingBox(),
    ]);
    if (!back || !field) return Number.NEGATIVE_INFINITY;
    return field.y - (back.y + back.height);
  }

  /** The live Wikipedia mobile header exposes its wordmark as “Wikipedia”. */
  async wikipediaHeaderClearance(): Promise<number> {
    const [back, more, wordmark] = await Promise.all([
      this.backButton.boundingBox(),
      this.#screen.getByRole("button", "More").boundingBox(),
      this.#screen
        .getByRole("image", "Wikipedia")
        .or(this.pageLink("Wikipedia"))
        .first()
        .boundingBox(),
    ]);
    if (!back || !more || !wordmark) throw new Error("Missing reader frames");
    return wordmark.y - Math.max(back.y + back.height, more.y + more.height);
  }

  /**
   * Vertical distance between the selected line and the Highlight button,
   * normalized by the Highlight button's height so iOS logical points and
   * Android physical pixels share the same scale.
   */
  async selectionDistance(text: string): Promise<number> {
    const [run, action] = await Promise.all([
      this.pageText(text).boundingBox(),
      this.highlightButton.boundingBox(),
    ]);
    if (!run || !action) throw new Error("Missing text or tooltip frame");
    const lineCenter = run.y + run.height / 2;
    return Math.abs(action.y + action.height / 2 - lineCenter) / action.height;
  }

  /** Opens the highlight's place in the page; one per highlight in the notes panel. */
  get textReferenceButtons(): Locator {
    return this.#screen.getByRole("button", "Open text reference");
  }

  /** Text that is exactly `text`, such as a highlight's quote in the notes panel. */
  exactText(text: string): Locator {
    return this.#screen.getByText(
      new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
    );
  }

  /**
   * Closes the open sidebar sheet (Notes, Tags, Ask) the way a reader does:
   * on iOS the top bar's Back; on Android the system Back, because the sheet
   * covers the top bar there.
   */
  async closeSidebarPanel(): Promise<void> {
    if (platform === "android") {
      await this.#device.back();
      return;
    }
    await this.backButton.tap();
  }

  /**
   * A highlight's quote in the notes panel. Both platforms also expose the
   * page's own highlight mark of the same words as a text node: Android after
   * the notes panel in the screen's order, iOS before it.
   */
  notesQuote(text: string): Locator {
    const quotes = this.exactText(text);
    return platform === "android" ? quotes.first() : quotes.last();
  }

  /** The tag picker's search field, which the footer's "Add Tags" opens. */
  get tagSearchField(): Locator {
    return this.#screen
      .getByRole("textbox", "Search or add tags")
      .or(this.#screen.getByPlaceholder(/Search or add/));
  }

  get lastUsedTagsTab(): Locator {
    return this.#screen.getByRole("button", "Show last used tags");
  }

  /** The picker option that creates a tag with this name. */
  createTagOption(name: string): Locator {
    return this.#screen.getByText(`Create Tag "${name}"`, { exact: false });
  }

  /** A tag's name in the picker list. */
  pickerTag(name: string): Locator {
    return this.#screen.getByText(name, { exact: true }).last();
  }

  /**
   * A tag's row in the picker. Android exposes it as a group named by the
   * tag, its actions button and "Selected" when the page carries the tag,
   * with the row's selected state.
   */
  pickerTagRow(name: string): Locator {
    return this.#screen.getByRole(
      "group",
      new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} Tag actions`),
    );
  }

  /**
   * The selection toggle of the picker's rows. iOS exposes a row's toggle
   * as a "Selected" switch; Android WebView exposes it as a checkbox.
   */
  get tagSelectedToggles(): Locator {
    return this.#screen
      .getByRole("switch", "Selected")
      .or(this.#screen.getByRole("checkbox", "Selected"));
  }

  get noteEditor(): Locator {
    // Android WebView exposes the contenteditable ProseMirror editor by its
    // placeholder text ("Add a note...") instead of aria-label="Note editor".
    return this.#screen
      .getByRole("textbox", "Note editor")
      .or(this.#screen.getByRole("textbox", /^Add a note/));
  }
}
