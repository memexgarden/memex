import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { connectOpenRouterInSettings } from "../../../../extension/ai-provider-fixtures.ts";
import { test } from "../../../../extension/fixtures.ts";
import { ExtensionSidebarChatPageObject } from "../../../../page-objects/extension-sidebar-chat-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionYoutubePageObject } from "../../../../page-objects/extension-youtube-page-object.ts";

// YouTube opens a suggested video without a page load: the address changes
// first, the title about a second later. The titles come from the live pages.
// "Big Buck Bunny" by the Blender Foundation (CC BY 3.0).
const FIRST_VIDEO_ID = "aqz-KE-bpKQ";
// The library of the test backend has this video with its transcript.
const TRANSCRIBED_VIDEO = "https://www.youtube.com/watch?v=jM-b5-uD6jU";
const FIRST_VIDEO = `https://www.youtube.com/watch?v=${FIRST_VIDEO_ID}`;
const SEARCH = "Spring Blender Open Movie";
const SEARCH_RESULTS = `https://www.youtube.com/results?search_query=${SEARCH.replaceAll(" ", "+")}`;

const FINISHED_RUNS_SQL = `
    select id from ai_runtime_executions
    where user_id = $1 and task_kind = 'chat' and status = 'completed'`;

/** The part of a title that a chip shows also when it shortens the title. */
const chipTitle = (title: string) =>
  title.replace(/\s+/g, " ").trim().slice(0, 40).trim();

const readTitle = async (browser: Browser) =>
  (await browser.title()).replace(/ - YouTube$/, "").replace(/^\(\d+\) /, "");

/** The title of the open video, after YouTube replaced the earlier title. */
async function titleAfter(browser: Browser, earlierTitle: string) {
  await expect
    .poll(() => readTitle(browser))
    .not.toMatch(new RegExp(`^(?:YouTube)?$`));
  await expect.poll(() => readTitle(browser)).not.toBe(earlierTitle);
  return readTitle(browser);
}

/**
 * Waits until the first question is sent. The chat shows it earlier, while it
 * still opens.
 */
async function waitForSentQuestion(chat: ExtensionSidebarChatPageObject) {
  await expect(chat.userMessages).toHaveCount(1, { timeout: 30_000 });
  await expect(chat.editMessage(0)).toBeVisible({ timeout: 30_000 });
}

/**
 * The message field is back after the answer, and it takes the cursor. The keys
 * then type text in it, until the person uses the page again.
 */
async function waitForCursorInChat(chat: ExtensionSidebarChatPageObject) {
  await expect(chat.sendButton).toBeVisible({ timeout: 30_000 });
  await expect(chat.messageField).toBeFocused();
}

/** The chat holds one question, about this video only. */
async function expectSummaryOf(
  chat: ExtensionSidebarChatPageObject,
  title: string,
  otherTitle: string,
) {
  await expect(chat.userMessages).toHaveCount(1, { timeout: 30_000 });
  const question = chat.userMessages.first();
  await expect(chat.referenceIn(question, chipTitle(title))).toBeVisible();
  await expect(
    chat.referenceIn(chat.inPage, chipTitle(otherTitle)),
  ).toHaveCount(0);
  await expect(chat.deletedReferences).toHaveCount(0);
  await expect(chat.sendFailedAlert).toHaveCount(0);
}

const nextVideoTest = test.extend<{
  onVideo: {
    youtube: ExtensionYoutubePageObject;
    chat: ExtensionSidebarChatPageObject;
    sidebar: ExtensionSidebarPageObject;
    firstTitle: string;
  };
}>({
  onVideo: async (
    { app, browser, screen, extension, extensionDb, signedInExtension },
    use,
  ) => {
    await connectOpenRouterInSettings(
      app,
      screen,
      extension.namespace,
      extensionDb,
      signedInExtension,
    );
    const inPage = extension.inPage(browser);
    const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
    await extension.openWebsite(browser, FIRST_VIDEO);
    await use({
      youtube,
      chat: new ExtensionSidebarChatPageObject(inPage),
      sidebar: new ExtensionSidebarPageObject(inPage),
      firstTitle: await titleAfter(browser, ""),
    });
  },
});

nextVideoTest(
  "Summarize on a suggested video starts a summary of that video while the summary of the earlier video is open",
  async ({ browser, onVideo: { youtube, chat, firstTitle } }) => {
    await youtube.summarize.tap();
    await waitForSentQuestion(chat);

    await youtube.openSuggestedVideo();
    const nextTitle = await titleAfter(browser, firstTitle);
    await youtube.summarize.tap();

    await expectSummaryOf(chat, nextTitle, firstTitle);
  },
);

nextVideoTest(
  "Summarize right after the click on a suggested video uses the new video and its title",
  async ({ browser, onVideo: { youtube, chat, firstTitle } }) => {
    await youtube.openSuggestedVideo();
    await youtube.summarize.tap();

    const nextTitle = await titleAfter(browser, firstTitle);
    await expectSummaryOf(chat, nextTitle, firstTitle);
  },
);

nextVideoTest(
  "Summarize opens the sidebar again on a suggested video after the person closed it",
  async ({ browser, onVideo: { youtube, chat, sidebar, firstTitle } }) => {
    await youtube.summarize.tap();
    await waitForSentQuestion(chat);
    await sidebar.closeSidebar.tap();
    await expect(chat.userMessages.first()).toBeHidden();

    await youtube.openSuggestedVideo();
    const nextTitle = await titleAfter(browser, firstTitle);
    await youtube.summarize.tap();

    await expectSummaryOf(chat, nextTitle, firstTitle);
  },
);

nextVideoTest(
  "an open summary keeps its references when the person opens a suggested video and goes back",
  async ({ browser, onVideo: { youtube, chat, firstTitle } }) => {
    await youtube.summarize.tap();
    await expect(chat.userMessages).toHaveCount(1, { timeout: 30_000 });
    const reference = chat.referenceIn(
      chat.userMessages.first(),
      chipTitle(firstTitle),
    );
    await expect(reference).toBeVisible();

    await youtube.openSuggestedVideo();
    const nextTitle = await titleAfter(browser, firstTitle);
    await expect(reference).toBeVisible();
    await expect(chat.deletedReferences).toHaveCount(0);

    await browser.back();
    await youtube.waitForVideo(FIRST_VIDEO_ID);
    await titleAfter(browser, nextTitle);
    await expect(reference).toBeVisible();
    await expect(chat.deletedReferences).toHaveCount(0);
  },
);

nextVideoTest(
  "a question keeps its video when the person opens a suggested video right after Summarize",
  async ({ browser, onVideo: { youtube, chat, sidebar, firstTitle } }) => {
    await youtube.summarize.tap();
    // A click that Memex could not take before the video changed is dropped.
    await sidebar.closeSidebar.waitFor({ state: "visible" });
    await youtube.openSuggestedVideo();
    const nextTitle = await titleAfter(browser, firstTitle);
    await expectSummaryOf(chat, firstTitle, nextTitle);

    await youtube.summarize.tap();
    await expectSummaryOf(chat, nextTitle, firstTitle);
  },
);

nextVideoTest(
  "Summarize right after a video opens from the search results uses the title of that video",
  async ({ browser, onVideo: { youtube, chat, firstTitle } }) => {
    // A new document, whose first video opens without a page load.
    await browser.goto(SEARCH_RESULTS);
    await youtube.openSuggestedVideo();
    await youtube.summarize.tap();

    await youtube.videoTitle.waitFor({ state: "visible" });
    const title = await titleAfter(browser, SEARCH);
    expect(title).not.toBe(firstTitle);
    await expectSummaryOf(chat, title, firstTitle);
  },
);

nextVideoTest(
  "Summarize right after a change of video starts its own chat, and the earlier question finishes in the cloud",
  async ({
    browser,
    extension,
    extensionDb,
    signedInExtension,
    onVideo: { youtube, chat, sidebar, firstTitle: title },
  }) => {
    const finishedRuns = async () =>
      (await extensionDb.query(FINISHED_RUNS_SQL, [signedInExtension.id]))
        .length;
    await extension.openWebsite(browser, TRANSCRIBED_VIDEO);
    const firstTitle = await titleAfter(browser, title);
    const earlierRuns = await finishedRuns();

    await youtube.summarize.tap();
    await sidebar.closeSidebar.waitFor({ state: "visible" });
    await youtube.openSuggestedVideo();
    await youtube.summarize.tap();

    const nextTitle = await titleAfter(browser, firstTitle);
    await expectSummaryOf(chat, nextTitle, firstTitle);
    // The backend can answer only the first question: it knows that video.
    await expect.poll(finishedRuns, { timeout: 30_000 }).toBe(earlierRuns + 1);
    await expectSummaryOf(chat, nextTitle, firstTitle);
    await expect(chat.finishedAnswers).toHaveCount(0);
  },
);

nextVideoTest(
  "Ask AI on a suggested video starts a chat about that video while the chat about the earlier video is open",
  async ({ browser, onVideo: { youtube, chat, firstTitle } }) => {
    await browser.keyboard.press("Alt+k");
    await waitForSentQuestion(chat);
    await waitForCursorInChat(chat);

    await youtube.openSuggestedVideo();
    const nextTitle = await titleAfter(browser, firstTitle);
    await browser.keyboard.press("Alt+k");
    await expectSummaryOf(chat, nextTitle, firstTitle);

    // The chat is about the open video now, so the keys close and open it.
    // They type text while the cursor is in the chat.
    await expect(chat.messages).toHaveCount(2);
    await youtube.videoTitle.tap();
    await browser.keyboard.press("Alt+k");
    await expect(chat.userMessages.first()).toBeHidden();
    await browser.keyboard.press("Alt+k");
    await expectSummaryOf(chat, nextTitle, firstTitle);
  },
);

nextVideoTest(
  "Ask AI right after the click on a suggested video uses the new video and its title",
  async ({ browser, onVideo: { youtube, chat, firstTitle } }) => {
    await browser.keyboard.press("Alt+k");
    await expect(chat.userMessages).toHaveCount(1, { timeout: 30_000 });
    await expect(chat.messages).toHaveCount(2);
    await waitForCursorInChat(chat);

    await youtube.openSuggestedVideo();
    await browser.keyboard.press("Alt+k");

    const nextTitle = await titleAfter(browser, firstTitle);
    await expectSummaryOf(chat, nextTitle, firstTitle);
  },
);

nextVideoTest(
  "Summarize on a suggested video asks before it discards the text that waits in the open chat",
  async ({ browser, onVideo: { youtube, chat, firstTitle } }) => {
    await youtube.summarize.tap();
    await waitForSentQuestion(chat);
    await expect(chat.messages).toHaveCount(2);
    const text = `Not sent ${crypto.randomUUID().slice(0, 8)}`;
    await chat.messageField.tap();
    await chat.messageField.pressSequentially(text);

    await youtube.openSuggestedVideo();
    const nextTitle = await titleAfter(browser, firstTitle);
    await youtube.summarize.tap();
    await expect(chat.discardDraft).toBeVisible();
    await expect(chat.chatEditorsWithText(text)).toHaveCount(1);
    await chat.discardDraft.tap();

    await expectSummaryOf(chat, nextTitle, firstTitle);
    await expect(chat.chatEditorsWithText(text)).toHaveCount(0);
  },
);

nextVideoTest(
  "a suggested video has its own notes, and a note that is not saved waits on its video",
  async ({ browser, onVideo: { youtube, sidebar, firstTitle } }) => {
    const text = `Not saved ${crypto.randomUUID().slice(0, 8)}`;
    await youtube.addNote.tap();
    await sidebar.noteEditor.pressSequentially(text);
    await expect(sidebar.noteEditor).toContainText(text);
    const draft = await sidebar.noteEditor.textContent();

    await youtube.openSuggestedVideo();
    const nextTitle = await titleAfter(browser, firstTitle);
    await expect(sidebar.noteEditor).toBeVisible();
    await expect(sidebar.noteEditor).not.toContainText(text);
    // The keys still control the player.
    await expect(sidebar.noteEditor).not.toBeFocused();
    await youtube.addNote.tap();
    await expect(sidebar.noteEditor).toHaveText(/^\s*\d+:\d{2}\s*$/);

    await browser.back();
    await youtube.waitForVideo(FIRST_VIDEO_ID);
    await titleAfter(browser, nextTitle);
    await expect(sidebar.noteEditor).toHaveText(draft ?? "");
    await expect(sidebar.noteEditor).not.toBeFocused();
  },
);

test("an open transcript gives way to that of the suggested video", async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  const inPage = extension.inPage(browser);
  const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
  await extension.openWebsite(browser, TRANSCRIBED_VIDEO);
  await youtube.transcript.tap();
  await youtube.waitForTranscript(30_000);

  // The test backend cannot read the transcript of another video.
  await youtube.openSuggestedVideo();
  await expect(youtube.transcriptNotLoaded).toBeVisible({ timeout: 30_000 });
  await expect(youtube.transcriptSegments).toHaveCount(0);

  await browser.back();
  await youtube.waitForTranscript(30_000);
});
