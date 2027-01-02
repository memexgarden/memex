import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  holdChatStream,
  readChatMessages,
  readChatThreads,
  signIn,
  test,
} from "../../fixtures.ts";
import { saveCapturedPagesFromTwoDomains } from "../../fixtures-captured-pages.ts";
import { FAKE_OPENROUTER_KEY } from "../../fake-openrouter/key.ts";
import { AskChatPageObject } from "../../page-objects/ask-chat-page-object.ts";
import { ChatThreadPageObject } from "../../page-objects/chat-thread-page-object.ts";
import { LibraryPageObject } from "../../page-objects/library-page-object.ts";
import { SettingsAiPageObject } from "../../page-objects/settings-ai-page-object.ts";

// On a desktop dashboard "Add to AI" follows the Ask button setting, else the
// connected provider (search-container logic resolveAgentTarget). OpenRouter
// has no app of its own, so the item goes to Memex's own Ask composer. The
// agent setup without a provider is in dashboard/external-agent-handoff.e2e.ts.
describe("add a search result to AI on the desktop dashboard", () => {
  test("adds the item to Memex's chat without asking when OpenRouter is connected", async ({
    app,
    browser,
    screen,
    accounts,
    evidence,
  }) => {
    const account = await accounts.create();
    const [page] = await saveCapturedPagesFromTwoDomains(account);
    await signIn(app, browser, account);
    const settings = new SettingsAiPageObject(app, screen);
    const library = new LibraryPageObject(app, screen);
    const ask = new AskChatPageObject(app, screen, browser);
    await settings.goto();
    await settings.connectApiKey("OpenRouter", FAKE_OPENROUTER_KEY);
    await expect(settings.addProviderDialog).toBeHidden();
    await library.goto();
    await expect(library.card(page!.title!)).toBeVisible();

    await library.chooseCardAction(page!.title!, "Add to AI");

    await expect(browser).toHaveURL(/\/dashboard\/ask(?:[?#].*)?$/);
    await expect(ask.referenceChips).toHaveCount(1);
    await expect(ask.askSetupDialog).toBeHidden();
    expect(await readChatThreads(account)).toEqual([]);

    const thread = new ChatThreadPageObject(screen);
    const stream = await holdChatStream(browser);
    const question = "Summarize this page.";
    await ask.ask(question);
    await expect.poll(stream.sent, { timeout: 60_000 }).toBeGreaterThan(0);
    const reply = ask.messageArticles.last();
    const viewports = [
      { width: 1280, height: 720 },
      { width: 390, height: 844 },
    ];
    for (const viewport of viewports) {
      await browser.setViewport(viewport);
      await expect(thread.readingStatus).toContainText(page.title);
      await expect(thread.readingStatus).toContainText(
        new URL(page.url).hostname,
      );
      await evidence.capture("reading-page", reply, { scale: 1 });
    }
    stream.release();
    await ask.waitForFinishedAnswers(1);
    const threadId = await ask.openChatSessionId();
    expect(threadId).toBeTruthy();
    expect((await readChatThreads(account)).map((row) => row.id)).toEqual([
      threadId,
    ]);
    const conversation = async () =>
      (await readChatMessages(account, threadId!)).filter(
        ({ role }) => role === "user" || role === "assistant",
      );
    await expect
      .poll(async () => (await conversation()).map(({ role }) => role), {
        timeout: 30_000,
      })
      .toEqual(["user", "assistant"]);
    const messages = await conversation();
    expect(messages[0]!.text).toBe(question);
    expect(messages[1]!.text.trim()).not.toBe("");
    await expect(thread.readingStatus).toBeHidden();
    await thread.completedActivity.click();
    for (const viewport of viewports) {
      await browser.setViewport(viewport);
      await expect(reply).toContainText(page.title);
      await evidence.capture("source-history", reply, { scale: 1 });
    }
  });
});
