import type { Locator } from "e2e";

interface Queries<Control> {
  getByRole(
    role: "alert" | "button" | "group" | "heading" | "list" | "main",
    options?: { name: string | RegExp; exact?: boolean },
  ): Control;
}

interface ConnectPromptControl<Control> extends Queries<Control> {
  getByText(text: string, options: { exact: boolean }): Control;
  last(): Control;
  click(): Promise<unknown>;
  isVisible(): Promise<boolean>;
  textContent(): Promise<string | null>;
}

/**
 * The extension's connection window (`prompt.html?mode=connect`): the servers
 * that ask to connect, and the servers that this extension knows. Locates by
 * role and accessible text only; never asserts. The type of its controls is
 * open, because neither the window that the extension opens itself nor a
 * restarted browser has an e2e `Screen`.
 */
export class ExtensionConnectPromptPageObject<
  Control extends ConnectPromptControl<Control> = Locator,
> {
  readonly heading: Control;
  /** Shown only while a server waits for an answer. */
  readonly requestHeading: Control;
  readonly accept: Control;
  readonly deny: Control;
  /** Makes a connected server the active one. */
  readonly use: Control;
  readonly remove: Control;
  /** The controls of the last connected server, which is the last added one. */
  readonly last: { use: Control; remove: Control };
  /** A failed action, or the warning of a server that does not fit the extension. */
  readonly error: Control;

  constructor(readonly screen: Queries<Control>) {
    const button = (name: string) =>
      screen.getByRole("button", { name, exact: true });
    this.heading = screen.getByRole("heading", { name: "Connected servers" });
    this.requestHeading = screen.getByRole("heading", {
      name: /^Connection requests?$/,
    });
    this.accept = button("Accept");
    this.deny = button("Deny");
    this.use = button("Use");
    this.remove = button("Remove");
    this.last = { use: this.use.last(), remove: this.remove.last() };
    this.error = screen.getByRole("main").getByRole("alert");
  }

  /** A connected server, by its address. A request can show the same address. */
  server(address: string): Control {
    return this.screen
      .getByRole("list", { name: "Connected servers" })
      .getByText(address, { exact: true });
  }

  /** A waiting request, by the name that the server gives itself. */
  request(displayName: string): Control {
    return this.screen.getByRole("group", { name: displayName });
  }

  /** The address in a waiting request. Two servers can have the same name. */
  address(origin: string): Control {
    return this.screen.getByRole("group").getByText(origin, { exact: true });
  }
}
