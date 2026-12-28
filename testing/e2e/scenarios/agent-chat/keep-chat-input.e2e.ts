import type { Browser, WebApp } from "@e2e-dev/web";
import { describe } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";
import { FAKE_OPENROUTER_KEY } from "../../fake-openrouter/key.ts";
import {
  readChatThreads,
  signIn,
  test,
  type TestAccount,
  waitUntilDefaultModelIsReady,
} from "../../fixtures.ts";
import { saveCapturedPage } from "../../fixtures-captured-pages.ts";
import { AskChatPageObject } from "../../page-objects/ask-chat-page-object.ts";
import { ViewerPageObject } from "../../page-objects/viewer-page-object.ts";

const SAVED_PAGE_URL = "https://en.wikipedia.org/wiki/Echidna";
const DRAFT = "Where does it live?";

/** Connects in the chat, which works the same at each screen width. */
async function connectOpenRouter(ask: AskChatPageObject) {
  await ask.goto();
  await ask.openModelPicker();
  await ask.openProviderTab("OpenRouter");
  await ask.saveOpenRouterKeyInPicker(FAKE_OPENROUTER_KEY);
  await expect(ask.modelRows.first()).toBeVisible({ timeout: 30_000 });
  await waitUntilDefaultModelIsReady();
  await ask.goto();
  await expect(ask.modelSelectorButton).toBeVisible();
}

async function setUpReader(
  app: WebApp,
  browser: Browser,
  screen: Screen,
  account: TestAccount,
) {
  const page = await saveCapturedPage(account, SAVED_PAGE_URL);
  await signIn(app, browser, account);
  const ask = new AskChatPageObject(app, screen, browser);
  await connectOpenRouter(ask);
  return { page, viewer: new ViewerPageObject(app, screen, browser), ask };
}

test("the model button still says that no model is available after the model list was open", async ({
  app,
  browser,
  screen,
  accounts,
  evidence,
}) => {
  await signIn(app, browser, await accounts.create());
  const ask = new AskChatPageObject(app, screen, browser);
  await ask.goto();
  await expect(ask.modelsUnavailableButton).toBeVisible();

  await ask.openModelPicker();
  await expect(ask.refreshModelsButton).toBeVisible({ timeout: 30_000 });
  await evidence.capture("model-list-without-account", undefined, {
    layout: true,
  });
  await ask.modelPicker.press("Escape");
  await expect(ask.modelPicker).toBeHidden();

  await evidence.capture("model-button-without-account", undefined, {
    layout: true,
  });
  await expect(ask.modelsUnavailableButton).toBeVisible();
});

describe("Ask AI opened again on the same page", () => {
  test(
    "beside the page, the draft keeps its text and one reference to the page",
    { timeout: 180_000 },
    async ({ app, browser, screen, accounts, evidence }) => {
      const account = await accounts.create();
      const { page, viewer, ask } = await setUpReader(
        app,
        browser,
        screen,
        account,
      );
      await viewer.open(page.id);
      const openAsk = () =>
        viewer
          .sidebarActionButton("Ask AI")
          .click({ modifiers: ["Shift"], timeout: 30_000 });
      await openAsk();
      await expect(ask.referenceChip(page.title)).toHaveCount(1);
      await ask.typeMessage(DRAFT);
      await viewer.sidebarActionButton("Show notes").click();
      await expect(ask.messageField).toBeHidden();

      await openAsk();
      await expect(ask.messageField).toContainText(DRAFT);

      await evidence.capture("ask-opened-again", undefined, { layout: true });
      await expect(ask.referenceChip(page.title)).toHaveCount(1);
      expect(await readChatThreads(account)).toEqual([]);
    },
  );

  test(
    "on a phone, the draft keeps its text and one reference to the page",
    { timeout: 180_000 },
    async ({ app, browser, screen, accounts, evidence }) => {
      const account = await accounts.create();
      const { page, viewer, ask } = await setUpReader(
        app,
        browser,
        screen,
        account,
      );
      await viewer.openOnPhone(page.id);
      await expect(viewer.phoneFooterButton("Ask")).toBeVisible({
        timeout: 30_000,
      });
      await viewer.shiftTapPhoneFooterAi();
      await expect(ask.referenceChip(page.title)).toHaveCount(1);
      await ask.typeMessage(DRAFT);
      await viewer.closePhoneRouteSheet();

      await viewer.shiftTapPhoneFooterAi();
      await expect(ask.messageField).toContainText(DRAFT);

      await evidence.capture("ask-opened-again-on-phone", undefined, {
        layout: true,
      });
      await expect(ask.referenceChip(page.title)).toHaveCount(1);
      expect(await readChatThreads(account)).toEqual([]);
    },
  );
});
