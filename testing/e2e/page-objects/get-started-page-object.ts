import type { WebApp } from "@e2e-dev/web";
import type { Locator, Screen } from "e2e";

/** The new-user onboarding steps at `/get-started`. */
export class GetStartedPageObject {
  readonly #app: WebApp;
  readonly #screen: Screen;

  constructor(app: WebApp, screen: Screen) {
    this.#app = app;
    this.#screen = screen;
  }

  async goto(): Promise<void> {
    await this.#app.open("/get-started");
  }

  async openAgentsStep(): Promise<void> {
    await this.goto();
    await this.phoneIntroStep.or(this.agentsStep).waitFor({
      state: "visible",
      timeout: 30_000,
    });
    if (await this.phoneIntroStep.isVisible())
      await this.continueButton.click();
  }

  /** The first screen on phones, before the agents step. */
  get phoneIntroStep(): Locator {
    return this.#screen.getByRole("heading", {
      name: "Save & search anything you come across",
    });
  }

  get continueButton(): Locator {
    return this.#screen.getByRole("button", {
      name: "Continue",
      exact: true,
    });
  }

  get agentsStep(): Locator {
    return this.#screen.getByRole("heading", {
      name: "Let your agents talk to Memex",
    });
  }

  agent(name: string): Locator {
    return this.#screen.getByRole("button", { name, exact: true });
  }

  get prompt(): Locator {
    return this.#screen.getByLabel("Prompt for your agent");
  }

  get copyButton(): Locator {
    return this.#screen.getByRole("button", { name: "Copy", exact: true });
  }

  get details(): Locator {
    return this.#screen.getByRole("tab", { name: "Details" });
  }

  get command(): Locator {
    return this.#screen.getByLabel("Command", { exact: true });
  }

  get mcpUrl(): Locator {
    return this.#screen.getByLabel("MCP URL", { exact: true });
  }

  text(value: string | RegExp): Locator {
    return this.#screen.getByText(value);
  }

  /** Opens the instructions for one AI app. */
  async chooseAgent(name: string): Promise<void> {
    await this.#screen.getByRole("button", { name, exact: true }).click();
  }

  get extensionStep(): Locator {
    return this.#screen.getByRole("heading", {
      name: "Save, annotate & summarize without context switches",
    });
  }

  get nextButton(): Locator {
    return this.#screen.getByRole("button", { name: "Next", exact: true });
  }

  get previousButton(): Locator {
    return this.#screen.getByRole("button", {
      name: "Previous",
      exact: true,
    });
  }

  get finishButton(): Locator {
    return this.#screen.getByRole("button", { name: "Finish", exact: true });
  }

  get continueWithoutExtensionButton(): Locator {
    return this.#screen.getByRole("button", {
      name: "Continue without extension",
      exact: true,
    });
  }

  async next(): Promise<void> {
    await this.nextButton.click();
  }

  async previous(): Promise<void> {
    await this.previousButton.click();
  }
}
