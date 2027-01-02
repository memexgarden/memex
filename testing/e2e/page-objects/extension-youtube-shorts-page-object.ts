import type { Locator, Screen } from "e2e";

/**
 * A Short on YouTube, or on its stand-in, with the extension installed. The
 * extension adds no action-bar button here: it listens to YouTube's own Like
 * and Bookmark buttons and answers with its save notification in the in-page
 * UI.
 */
export class ExtensionYoutubeShortsPageObject {
  readonly like: Locator;
  readonly likeSignInPrompt: Locator;
  readonly savingNotification: Locator;
  readonly savedNotification: Locator;
  readonly anySaveNotification: Locator;

  constructor(screen: Screen, inPage: Locator) {
    this.like = screen
      .getByRole("button", { name: /^like this video/i })
      .first();
    this.likeSignInPrompt = screen.getByText(
      "Sign in to make your opinion count.",
      { exact: true },
    );
    this.savingNotification = inPage.getByText(
      "Saving YouTube Short to Memex",
      { exact: true },
    );
    this.savedNotification = inPage.getByText("Saved YouTube Short to Memex", {
      exact: true,
    });
    this.anySaveNotification = this.savedNotification.or(
      this.savingNotification,
    );
  }
}
