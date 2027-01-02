import { expect } from "e2e";
import { readChatMessages, signIn, test } from "../../fixtures.ts";
import { connectOpenRouter } from "../../fixtures-openrouter.ts";
import { AskChatPageObject } from "../../page-objects/ask-chat-page-object.ts";
import { QueuedMessageMenuPageObject } from "../../page-objects/queued-message-menu-page-object.ts";

// The fake OpenRouter streams an essay long enough to queue messages.
const LONG_QUESTION =
  "Write a 1500-word essay about the life cycle of tardigrades, with headings.";
const SIZE = "In one sentence, how big is an adult tardigrade?";
const HABITAT = "In one sentence, where do tardigrades live?";

test(
  "a person who cannot drag moves a queued message up with its menu",
  { timeout: 420_000 },
  async ({ app, browser, screen, accounts, evidence }) => {
    const account = await accounts.create();
    await signIn(app, browser, account);
    await connectOpenRouter(app, screen);
    const ask = new AskChatPageObject(app, screen, browser);
    const menu = new QueuedMessageMenuPageObject(screen);
    await ask.goto();
    await ask.ask(LONG_QUESTION);
    await expect(ask.stopButton).toBeVisible();
    await ask.queueFollowUp(SIZE);
    await ask.queueFollowUp(HABITAT);

    // Desktop: down and up again. Phone: up, which stays.
    await menu.openFor(ask.queuedMessage(1, 2));
    await expect(menu.moveUp).toBeDisabled();
    await evidence.capture("menu-desktop", undefined, { layout: true });
    await menu.moveDown.click();
    await expect(ask.queuedMessage(1, 2)).toContainText(HABITAT);
    await menu.openFor(ask.queuedMessage(1, 2));
    await menu.moveDown.click();
    await expect(ask.queuedMessage(1, 2)).toContainText(SIZE);

    await browser.setViewport({ width: 390, height: 844 });
    await menu.openFor(ask.queuedMessage(2, 2));
    await expect(menu.moveDown).toBeDisabled();
    await evidence.capture("menu-phone", undefined, { layout: true });
    await menu.moveUp.click();

    await expect(ask.queuedMessage(1, 2)).toContainText(HABITAT);
    await expect(ask.queuedMessage(2, 2)).toContainText(SIZE);
    await expect(menu.moveUp).toBeHidden();
    await ask.waitForFinishedAnswers(3, 360_000);
    const threadId = await ask.openChatSessionId();
    await expect
      .poll(
        async () =>
          (await readChatMessages(account, threadId!))
            .filter((message) => message.role === "user")
            .map((message) => message.text),
        { timeout: 30_000 },
      )
      .toEqual([LONG_QUESTION, HABITAT, SIZE]);
  },
);
