import type { Locator, Screen } from "e2e";

/**
 * The "Result template" editor that a result card's "Edit copy template"
 * opens: per content type, copy results as the Memex embed card or as custom
 * Markdown with placeholders. Locates by role, label and text only; never
 * asserts.
 */
export class ResultTemplateEditorPageObject {
  readonly #screen: Screen;

  constructor(screen: Screen) {
    this.#screen = screen;
  }

  /** "Copy" in an open result card menu. */
  get copyMenuItem(): Locator {
    return this.#screen.getByRole("menuitem", { name: /^Copy\b/ });
  }

  get cardMenu(): Locator {
    return this.#screen.getByRole("menu");
  }

  /** The button beside the hovered "Copy" row. */
  get editCopyTemplate(): Locator {
    return this.#screen.getByRole("menuitem", {
      name: "Edit copy template",
      exact: true,
    });
  }

  /** The button itself has only an icon, so this text is its tooltip. */
  get editCopyTemplateTooltip(): Locator {
    return this.#screen.getByText("Edit copy template", { exact: true });
  }

  /** From an open result card menu, with the mouse, the way a person does it. */
  async open(): Promise<void> {
    await this.copyMenuItem.hover();
    await this.editCopyTemplate.click();
  }

  get heading(): Locator {
    return this.#screen.getByRole("heading", {
      name: "Result template",
      exact: true,
    });
  }

  get embedCard(): Locator {
    return this.#screen.getByRole("radio", {
      name: "Embed card",
      exact: true,
    });
  }

  get customMarkdown(): Locator {
    return this.#screen.getByRole("radio", {
      name: "Custom Markdown",
      exact: true,
    });
  }

  get templateField(): Locator {
    return this.#screen.getByRole("textbox", {
      name: "Markdown result template",
      exact: true,
    });
  }

  /** "Insert {{placeholder}}" of one available placeholder. */
  insertPlaceholder(placeholder: string): Locator {
    return this.#screen.getByRole("button", {
      name: `Insert {{${placeholder}}}`,
      exact: true,
    });
  }

  get saveTemplate(): Locator {
    return this.#screen.getByRole("button", {
      name: "Save template",
      exact: true,
    });
  }

  get cancel(): Locator {
    return this.#screen.getByRole("button", { name: "Cancel", exact: true });
  }
}
