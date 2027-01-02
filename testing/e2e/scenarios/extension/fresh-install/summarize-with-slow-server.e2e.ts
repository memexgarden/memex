import type { Browser } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";
import { addFakeChatGptLogin } from "../../../extension/ai-provider-fixtures.ts";
import {
  createExtensionTestAccount,
  test,
} from "../../../extension/fixtures.ts";
import type { ExtensionHarness } from "../../../extension/helpers.ts";
import { expireStoredSessions } from "../../../extension/stored-servers.ts";
import { ExtensionRibbonPageObject } from "../../../page-objects/extension-ribbon-page-object.ts";
import {
  ExtensionSidebarChatPageObject,
  type ChatFrame,
} from "../../../page-objects/extension-sidebar-chat-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";
import { ExtensionYoutubePageObject } from "../../../page-objects/extension-youtube-page-object.ts";

const PAGE =
  "https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Status/207";
const FIRST_VIDEO = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
const NEXT_VIDEO = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
// The new account has no prompts of its own.
const DEFAULT_PROMPT = "Summarize the key ideas of this page";
const SERVER_DELAY_MS = 4_000;
// Less than one answer of the server.
const OPENS_WITHIN_MS = 3_000;

/** Signs in with a new account that has a ChatGPT login. */
async function signInWithChatGpt(
  browser: Browser,
  screen: Screen,
  extension: ExtensionHarness,
): Promise<void> {
  const { namespace } = extension;
  const account = await createExtensionTestAccount(namespace);
  await addFakeChatGptLogin(namespace, account);
  await extension.openAuth(browser);
  await new ExtensionSignInPageObject(screen).logInWithEmail(
    account.email,
    account.password,
  );
  await browser.waitForURL(`${namespace.serverOrigin}/dashboard`);
  await expect
    .poll(
      async () =>
        (await extension.storedServers()).accounts[namespace.serverOrigin],
      { timeout: 20_000 },
    )
    .toBe(account.email);
}

/**
 * Each painted frame of the chat has the question with its prompt and, at the
 * bottom, the same empty text field.
 */
async function expectSteadyChat(
  browser: Browser,
  chat: ExtensionSidebarChatPageObject,
  press: () => Promise<void>,
): Promise<void> {
  const recording = await chat.watchFrames(browser);
  const click = Date.now();
  await press();
  await expect(chat.messageField).toBeVisible({ timeout: 20_000 });
  expect(Date.now() - click).toBeLessThan(OPENS_WITHIN_MS);
  // Long enough for the answers of the server that the send waits for.
  await new Promise((resolve) => setTimeout(resolve, SERVER_DELAY_MS * 2));
  const frames = await recording.stop();
  expect(frames.length).toBeGreaterThan(0);
  const isComplete = (frame: ChatFrame) =>
    // A bubble with only the reference to the page is not enough.
    frame.questionText?.includes(DEFAULT_PROMPT) === true &&
    frame.isFirstComposer &&
    // The prompt never passes through the composer.
    !frame.composerText?.includes(DEFAULT_PROMPT) &&
    frame.fromTop !== null &&
    frame.fromBottom !== null &&
    frame.fromTop > frame.fromBottom;
  expect(frames.filter((frame) => !isComplete(frame))).toEqual([]);
  const distances = frames.map(({ fromBottom }) => fromBottom ?? 0);
  expect(Math.max(...distances) - Math.min(...distances)).toBeLessThanOrEqual(
    2,
  );
}

for (const { state, isAsleep, isExpired } of [
  { state: "", isAsleep: false, isExpired: false },
  {
    state: " after Chrome stopped the extension",
    isAsleep: true,
    isExpired: false,
  },
  { state: " after the sign-in ran out", isAsleep: true, isExpired: true },
]) {
  test(`"Summarize" opens the chat of a ChatGPT account before the server answers${state}`, async ({
    browser,
    screen,
    extension,
  }) => {
    await signInWithChatGpt(browser, screen, extension);
    const inPage = extension.inPage(browser);
    const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
    const sidebar = new ExtensionSidebarPageObject(inPage);
    const chat = new ExtensionSidebarChatPageObject(inPage);
    // The first summary of this browser asks the server about the ChatGPT login.
    await extension.openWebsite(browser, FIRST_VIDEO);
    await youtube.summarize.tap();
    await expect(chat.messageField).toBeVisible({ timeout: 20_000 });

    if (isExpired) await expireStoredSessions(await extension.serviceWorker());
    if (isAsleep) await extension.stopServiceWorker();
    const [network] = await Promise.all([
      extension.slowBackgroundNetwork(SERVER_DELAY_MS),
      extension.openWebsite(browser, NEXT_VIDEO),
    ]);
    try {
      await youtube.summarize.waitFor({ state: "visible" });
      await expect(sidebar.closeSidebar).toBeHidden();
      await expectSteadyChat(browser, chat, () => youtube.summarize.tap());
    } finally {
      await network.restore();
    }
  });
}

test('"Ask AI" shows the question at once on a page where the press loads the app', async ({
  browser,
  screen,
  extension,
}) => {
  await signInWithChatGpt(browser, screen, extension);
  const inPage = extension.inPage(browser);
  const ribbon = new ExtensionRibbonPageObject(inPage, browser);
  const chat = new ExtensionSidebarChatPageObject(inPage);
  const [network] = await Promise.all([
    extension.slowBackgroundNetwork(SERVER_DELAY_MS),
    extension.openWebsite(browser, PAGE),
  ]);
  try {
    await ribbon.openWhenSettled();
    await expectSteadyChat(browser, chat, () => ribbon.ask.tap());
  } finally {
    await network.restore();
  }
});
