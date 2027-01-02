import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import { denyClipboardWrites } from "../../fixtures-clipboard.ts";
import { savePage, signIn, test } from "../../fixtures.ts";
import { AskChatPageObject } from "../../page-objects/ask-chat-page-object.ts";
import { LibraryPageObject } from "../../page-objects/library-page-object.ts";

const PAGE = "https://en.wikipedia.org/wiki/Zettelkasten";

describe("copy a result in the Obsidian sidebar", () => {
  test("puts the result on the clipboard although the host denies the clipboard API", async ({
    app,
    browser,
    screen,
    accounts,
  }) => {
    const account = await accounts.create();
    const page = await savePage(account, PAGE);
    await signIn(app, browser, account);
    const library = new LibraryPageObject(app, screen);
    const clipboard = new AskChatPageObject(app, screen, browser);
    // The address that the Obsidian plugin opens in its sidebar.
    await library.openAddress("/dashboard?host=obsidian");
    await expect(library.card(page.title!)).toBeVisible();
    await denyClipboardWrites(browser);

    await library.chooseCardAction(page.title!, "Copy");

    await expect(library.copiedMessage).toBeVisible();
    const copied = await clipboard.readClipboard();
    expect(copied.plainText).toContain(page.title!);
    expect(copied.plainText).toContain(PAGE);
  });
});
