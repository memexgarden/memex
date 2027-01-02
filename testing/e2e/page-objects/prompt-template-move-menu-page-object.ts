import type { Locator, Screen } from "e2e";

/** The menu of a prompt template row that moves it without a drag. */
export class PromptTemplateMoveMenuPageObject {
  readonly #screen: Screen;

  constructor(screen: Screen) {
    this.#screen = screen;
  }

  buttonIn(template: Locator): Locator {
    return template.getByRole("button", {
      name: "Move prompt template",
      exact: true,
    });
  }

  item(name: "Move up" | "Move down"): Locator {
    return this.#screen.getByRole("menuitem", { name, exact: true });
  }
}
