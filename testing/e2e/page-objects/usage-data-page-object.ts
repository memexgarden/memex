import type { Locator, Screen } from "e2e";

/** The question to a new account or a visitor, and its switch in the settings. */
export class UsageDataPageObject {
  readonly #screen: Screen;

  constructor(screen: Screen) {
    this.#screen = screen;
  }

  get question(): Locator {
    return this.#screen.getByRole("complementary", {
      name: "Help us improve Memex?",
    });
  }

  get failure(): Locator {
    return this.question.getByRole("alert");
  }

  get explanationLink(): Locator {
    return this.#screen.getByRole("link", { name: "How this works" });
  }

  /** The same question in the settings, until the account has an answer. */
  get setting(): Locator {
    return this.#screen.getByRole("region", {
      name: "Help improve Memex",
      exact: true,
    });
  }

  get allowInSettings(): Locator {
    return this.setting.getByRole("button", { name: "Allow", exact: true });
  }

  get failureInSettings(): Locator {
    return this.setting.getByRole("alert");
  }

  /** The answer that the question in the privacy policy shows. */
  chosen(answer: "Allow" | "No thanks"): Locator {
    return this.question.getByText(`You chose “${answer}”`, { exact: false });
  }

  async allow(): Promise<void> {
    await this.question
      .getByRole("button", { name: "Allow", exact: true })
      .click();
  }

  async refuse(): Promise<void> {
    await this.question
      .getByRole("button", { name: "No thanks", exact: true })
      .click();
  }
}
