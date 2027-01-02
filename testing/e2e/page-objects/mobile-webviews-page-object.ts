import type { Browser, WebApp } from "@e2e-dev/web";
import type { Screen } from "e2e";
import { ViewerPageObject } from "./viewer-page-object.ts";

export class MobileWebViewsPageObject extends ViewerPageObject {
  constructor(
    app: WebApp,
    screen: Screen,
    private readonly browser: Browser,
  ) {
    super(app, screen, browser);
  }

  private get article() {
    return this.browser.frameLocator('iframe[aria-label="Document content"]');
  }
  /** The page told the native app that Memex's own selection toolbar works. */
  get pageWithSelectionToolbar() {
    return this.browser.locator(
      'iframe[aria-label="Document content"][data-selection-toolbar="true"]',
    );
  }
  private get sidebar() {
    return this.browser.frameLocator('iframe[aria-label="Memex sidebar"]');
  }
  /** In the options of the selection toolbar. */
  get selectionSystemMenuSwitch() {
    return this.article.getByRole("switch", {
      name: "Enable system tooltip",
      exact: true,
    });
  }
  /** In the account menu of the sidebar. */
  get sidebarSystemMenuSwitch() {
    return this.sidebar.getByRole("switch", {
      name: "Enable system tooltip",
      exact: true,
    });
  }
  get sidebarAccountMenuButton() {
    return this.sidebar.getByRole("button", {
      name: "Open account menu",
      exact: true,
    });
  }
  get phoneTopBar() {
    return this.article.getByRole("navigation", { name: "Page navigation" });
  }
  get phoneBottomBar() {
    return this.article.getByRole("navigation", { name: "Page actions" });
  }
  get phoneRouteSheet() {
    return this.sidebar.getByRole("dialog", { name: "Memex", exact: true });
  }
  get phoneBackButton() {
    return this.phoneTopBar.getByRole("button", { name: "Back", exact: true });
  }

  get searchBar() {
    return this.phoneBottomBar.getByRole("group", {
      name: "Search",
      exact: true,
    });
  }

  get searchModeButton() {
    return this.phoneBottomBar.getByRole("button", {
      name: "Search mode",
      exact: true,
    });
  }

  get searchModeSheet() {
    return this.article.getByRole("dialog", {
      name: "Search mode",
      exact: true,
    });
  }

  searchOption(name: "Text" | "AI" | "This page" | "Ask your library") {
    return this.searchModeSheet.getByRole(
      name === "Ask your library" ? "menuitem" : "menuitemradio",
      {
        name: name === "Text" || name === "AI" ? `${name} Search` : name,
        exact: true,
      },
    );
  }

  get sheetSearchMode() {
    return this.phoneRouteSheet.getByRole("combobox", {
      name: "Search mode",
      exact: true,
    });
  }

  sheetSearchOption(name: "Use text search" | "Ask AI") {
    return this.sidebar.getByRole("option", { name, exact: true });
  }

  searchResult(title: string) {
    return this.phoneRouteSheet.getByRole("article", {
      name: title,
      exact: true,
    });
  }

  get pageSearchField() {
    return this.phoneBottomBar.getByLabel("Search this page", { exact: true });
  }

  get matchCount() {
    return this.phoneBottomBar.getByRole("status", {
      name: "Match count",
      exact: true,
    });
  }

  pageSearchButton(name: "Previous match" | "Next match" | "Clear search") {
    return this.phoneBottomBar.getByRole("button", { name, exact: true });
  }

  articleParagraph(text: RegExp) {
    return this.article.getByText(text);
  }

  get phoneMoreSheet() {
    return this.sidebar.getByRole("dialog", { name: "More", exact: true });
  }
  get chat() {
    return this.sidebar.getByRole("textbox", { name: "Chat message" }).or(
      this.sidebar.getByText("Connect your AI to continue", {
        exact: true,
      }),
    );
  }
  /** The sheet that Ask opens: the chat, or the AI setup without an AI. */
  get askSheet() {
    return this.phoneRouteSheet.or(
      this.sidebar.getByRole("dialog", {
        name: "Connect your AI to ask questions",
        exact: true,
      }),
    );
  }
  get connectAiMessage() {
    return this.sidebar.getByText("Connect your AI to ask questions", {
      exact: true,
    });
  }
  get publisher() {
    return this.article.getByText("Internet Engineering Task Force (IETF)", {
      exact: true,
    });
  }

  get siteNavigation() {
    return this.article.getByRole("navigation", { name: "Main navigation" });
  }
  get contentsLink() {
    return this.article.getByRole("link", {
      name: "contents section",
      exact: true,
    });
  }
  get contentsTitle() {
    return this.article.getByRole("heading", {
      name: "Contents",
      exact: true,
    });
  }

  articleHighlight(quote: string) {
    return this.article.getByText(quote, { exact: true });
  }

  noteQuote(quote: string) {
    return this.phoneRouteSheet.getByText(quote, { exact: true });
  }

  get openNoteReference() {
    return this.phoneRouteSheet.getByRole("button", {
      name: "Open text reference",
      exact: true,
    });
  }

  get noteTimestamp() {
    return this.phoneRouteSheet.getByText(/^\d+[mh] ago$/);
  }

  async noteQuoteAppearance(quote: string) {
    return this.browser.evaluate((quote) => {
      const frame = Array.from(document.getElementsByTagName("iframe")).find(
        (el) => el.getAttribute("aria-label") === "Memex sidebar",
      );
      const sheet = frame?.contentDocument?.querySelector(
        '[role="dialog"][aria-label="Memex"]',
      );
      if (!sheet) throw new Error("Missing sidebar sheet");
      const elements = Array.from(sheet.getElementsByTagName("*"));
      const text = elements.find((el) =>
        Array.from(el.childNodes).some(
          (node) =>
            node.nodeType === Node.TEXT_NODE && node.textContent === quote,
        ),
      );
      if (!text) throw new Error(`Missing quote: ${quote}`);
      const box = text.getBoundingClientRect();
      const transparent = "rgba(0, 0, 0, 0)";
      const hasColorBar = elements.some((el) => {
        const bar = el.getBoundingClientRect();
        return (
          bar.width > 0 &&
          bar.width < bar.height / 2 &&
          bar.right <= box.left &&
          bar.top <= box.top &&
          bar.bottom >= box.bottom &&
          getComputedStyle(el).backgroundColor !== transparent
        );
      });
      return {
        hasColorBar,
        hasTextFill: getComputedStyle(text).backgroundColor !== transparent,
      };
    }, quote);
  }

  get saveNote() {
    return this.phoneRouteSheet.getByRole("button", {
      name: "Save note",
      exact: true,
    });
  }

  /** A final locator assertion misses a collapsed field or spinner during opening. */
  async observeNotesOpening() {
    await this.browser.evaluate(() => {
      const frame = Array.from(document.getElementsByTagName("iframe")).find(
        (el) => el.getAttribute("aria-label") === "Memex sidebar",
      );
      const doc = frame?.contentDocument;
      if (!doc) throw new Error("Missing sidebar document");
      const seen = new Set<string>();
      // While the sheet slides in, its actions can be below the viewport
      // even though they already occupy their full height.
      const rendered = (name: string) =>
        doc.querySelector(`[aria-label="${name}"]`)?.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        });
      let id = 0;
      const sample = () => {
        if (rendered("Loading notes")) seen.add("loading");
        const sheet = doc.querySelector<HTMLElement>(
          '[role="dialog"][aria-label="Memex"]',
        );
        if (sheet && /\b\d+[mh] ago\b/.test(sheet.innerText))
          seen.add("timestamp");
        if (rendered("Note editor")) {
          seen.add(rendered("Save note") ? "expanded" : "collapsed");
        }
        id = requestAnimationFrame(sample);
      };
      sample();
      Reflect.set(window, "__finishNotesObservation", () => {
        cancelAnimationFrame(id);
        return Array.from(seen);
      });
      return true;
    });
  }

  async notesOpeningStates(): Promise<string[]> {
    return this.browser.evaluate(() =>
      Reflect.get(window, "__finishNotesObservation")(),
    );
  }

  async extraSurfaces() {
    return this.browser.evaluate(() => {
      const frame = Array.from(document.getElementsByTagName("iframe")).find(
        (el) => el.getAttribute("aria-label") === "Memex sidebar",
      );
      const sheet = frame?.contentDocument?.querySelector(
        '[role="dialog"][aria-label="Memex"]',
      );
      if (!sheet) throw new Error("Missing sidebar sheet");
      const bounds = sheet.getBoundingClientRect();
      return Array.from(sheet.getElementsByTagName("*")).filter((el) => {
        const rect = el.getBoundingClientRect();
        if (
          rect.width < bounds.width * 0.8 ||
          rect.height < bounds.height * 0.7 ||
          rect.bottom <= bounds.top ||
          rect.top >= bounds.bottom ||
          !el.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          })
        )
          return false;
        const style = getComputedStyle(el);
        return (
          style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
          style.backgroundImage !== "none" ||
          style.borderWidth !== "0px"
        );
      }).length;
    });
  }
}
