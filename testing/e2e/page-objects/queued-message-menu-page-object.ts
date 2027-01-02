import type { Locator, Screen } from "e2e";

/** The menu that reorders queued chat messages without a drag. */
export class QueuedMessageMenuPageObject {
  readonly #screen: Screen;

  constructor(screen: Screen) {
    this.#screen = screen;
  }

  async openFor(message: Locator): Promise<void> {
    await message
      .getByRole("button", { name: "Reorder queued message", exact: true })
      .click();
  }

  get moveUp(): Locator {
    return this.#screen.getByRole("menuitem", { name: "Move up", exact: true });
  }

  get moveDown(): Locator {
    return this.#screen.getByRole("menuitem", {
      name: "Move down",
      exact: true,
    });
  }
}
