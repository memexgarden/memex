import type { Locator, Screen } from "e2e";

/**
 * The web sign-in page (`/auth`) as a person with the extension uses it: the
 * sign-in form (client/src/features/auth/ui/index.tsx), the way to another
 * server, and the card that connects the extension of a signed-in person.
 * Locates by role and label only; never asserts.
 */
export class ExtensionSignInPageObject {
  readonly heading: Locator;
  readonly continueWithEmail: Locator;
  /** A provider that a server offers without a key of its own. */
  readonly continueWithProvider: Locator;
  /** A provider that a server offers only with a key, on its own page. */
  readonly signUpWithGoogle: Locator;
  readonly switchToLogIn: Locator;
  readonly email: Locator;
  readonly password: Locator;
  readonly logIn: Locator;
  /** What the screen shows once the person is signed in. */
  readonly signedIn: Locator;
  readonly error: Locator;
  /** Opens the form for the address of another server. */
  readonly selfHosted: Locator;
  /** Only on a self-hosted server. */
  readonly useMemexCloud: Locator;
  readonly selfHostedAddress: Locator;
  readonly continueToServer: Locator;
  readonly connectHeading: Locator;
  readonly connectExtension: Locator;
  readonly retryConnection: Locator;
  readonly continueToDashboard: Locator;
  readonly useAnotherAccount: Locator;

  constructor(readonly screen: Pick<Screen, "getByRole" | "getByLabel">) {
    this.heading = screen.getByRole("heading", "Welcome to Memex");
    this.continueWithEmail = screen.getByRole("button", "Continue with email");
    this.continueWithProvider = screen.getByRole(
      "button",
      "Continue with ChatGPT",
    );
    this.signUpWithGoogle = screen.getByRole("button", "Sign up with Google");
    this.switchToLogIn = screen.getByRole(
      "button",
      "Already have an account? Log in",
    );
    this.email = screen.getByRole("textbox", "Email");
    this.password = screen.getByLabel("Password");
    this.logIn = screen.getByRole("button", "Log in with email");
    this.signedIn = screen.getByRole("heading", "Login successful");
    this.error = screen.getByRole("alert");
    this.selfHosted = screen.getByRole("button", "Self-hosted?");
    this.useMemexCloud = screen.getByRole("button", "Use Memex Cloud");
    this.selfHostedAddress = screen.getByRole(
      "textbox",
      "Self-hosted server address",
    );
    this.continueToServer = screen.getByRole("button", {
      name: "Continue",
      exact: true,
    });
    this.connectHeading = screen.getByRole(
      "heading",
      "Connect browser extension",
    );
    this.connectExtension = screen.getByRole("button", "Connect extension");
    this.retryConnection = screen.getByRole("button", "Try again");
    this.continueToDashboard = screen.getByRole(
      "button",
      "Continue without connecting",
    );
    this.useAnotherAccount = screen.getByRole("button", "Use another account");
  }

  /** Opens the email form in log-in mode (the screen starts in sign-up mode). */
  async openEmailLogIn(): Promise<void> {
    await this.continueWithEmail.tap();
    if (await this.switchToLogIn.isVisible()) {
      await this.switchToLogIn.tap();
    }
  }

  async logInWithEmail(email: string, password: string): Promise<void> {
    await this.openEmailLogIn();
    await this.email.fill(email);
    await this.password.fill(password);
    await this.logIn.tap();
  }

  /** Goes to the sign-in page of a self-hosted server, by its address. */
  async goToSelfHosted(origin: string): Promise<void> {
    await this.selfHosted.tap();
    await this.selfHostedAddress.fill(origin);
    await this.continueToServer.tap();
  }
}
