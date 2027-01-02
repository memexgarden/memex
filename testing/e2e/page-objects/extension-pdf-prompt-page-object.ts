import type { Locator, Screen } from "e2e";

/** The button that the extension shows on a page with a PDF. Never asserts. */
export class ExtensionPdfPromptPageObject {
  readonly group: Locator;
  readonly open: Locator;
  readonly close: Locator;

  constructor(screen: Screen) {
    this.group = screen.getByRole("group", "Memex");
    this.open = this.group.getByRole("button", "Open in Memex");
    this.close = this.group.getByRole("button", "Close");
  }
}
