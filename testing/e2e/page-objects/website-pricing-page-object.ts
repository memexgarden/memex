import type { Browser } from "@e2e-dev/web";
import type { Screen } from "e2e";

export class WebsitePricingPageObject {
  readonly #screen: Screen;
  readonly #browser: Browser;

  constructor(screen: Screen, browser: Browser) {
    this.#screen = screen;
    this.#browser = browser;
  }

  get selfHostLinks() {
    return this.#screen.getByRole("link", { name: "Self host", exact: true });
  }

  get pricingLink() {
    return this.#screen
      .getByRole("link", { name: "Pricing", exact: true })
      .first();
  }

  tab(name: "We host" | "Self-hosted") {
    return this.#screen.getByRole("tab", { name, exact: true });
  }

  get panel() {
    return this.#screen.getByRole("tabpanel", { name: "Self-hosted" });
  }

  get command() {
    return this.panel.getByRole("textbox", { name: "Install command" });
  }

  get copy() {
    return this.panel.getByRole("button", { name: "Copy", exact: true });
  }

  get copied() {
    return this.panel.getByRole("button", { name: "Copied!", exact: true });
  }

  get copyError() {
    return this.panel.getByRole("alert");
  }

  get receipt() {
    return this.#screen.getByRole("img", { name: /excluding taxes/ });
  }

  async selfHostedInView() {
    const box = await this.tab("Self-hosted").boundingBox();
    const height = await this.#browser.evaluate(() => window.innerHeight);
    return !!box && box.y >= 0 && box.y + box.height <= height;
  }

  readClipboard() {
    return this.#browser.evaluate(() => navigator.clipboard.readText());
  }
}
