import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { ExtensionPdfPromptPageObject } from "../../../page-objects/extension-pdf-prompt-page-object.ts";
import { ExtensionSignInPageObject } from "../../../page-objects/extension-sign-in-page-object.ts";

// A web app without a session takes the extension's sign-in over here.
const SIGN_IN_LINKS_SQL = `
    select 1 from memex_auth.extension_session_link where user_id = $1`;
const SIGN_IN_LINK_RESTORE = "**/api/v1/auth/extension-link/session";
// A stable arXiv PDF, and the paper's own title from its first page. The reader
// shows the file name until the server has read the title.
const PDF_URL = "https://arxiv.org/pdf/2302.13971";
const PAPER_TITLE =
  /^(?:LLaMA: Open and Efficient Foundation Language Models|2302\.13971(?:\.pdf)?)$/;

test("a PDF opened with the button on its tab still shows in the reader when the web app lost its sign-in", async ({
  browser,
  screen,
  extension,
  extensionUser,
  extensionDb,
}) => {
  const { serverOrigin } = extension.namespace;
  const links = async () =>
    (await extensionDb.query(SIGN_IN_LINKS_SQL, [extensionUser.id])).length;
  const linksBefore = await links();
  // This tab could take the sign-in over before the reader does.
  await extension.closeOnboardingTab();
  await extension.openAuth(browser);
  await new ExtensionSignInPageObject(screen).logInWithEmail(
    extensionUser.email,
    extensionUser.password,
  );
  await browser.waitForURL(`${serverOrigin}/dashboard`);
  await expect
    .poll(
      async () => (await extension.storedServers()).accounts[serverOrigin],
      {
        timeout: 20_000,
      },
    )
    .toBe(extensionUser.email);
  await expect.poll(links, { timeout: 20_000 }).toBeGreaterThan(linksBefore);

  await extension.dropWebSession(browser);
  // The take-over is held, as on a loaded machine, until the reader asked.
  let heldRestores = 0;
  let releaseRestores: () => void = () => {};
  const restoresReleased = new Promise<void>((resolve) => {
    releaseRestores = resolve;
  });
  await browser.route(SIGN_IN_LINK_RESTORE, async (route) => {
    heldRestores++;
    await restoresReleased;
    await route.continue();
  });

  await browser.goto(PDF_URL);
  await new ExtensionPdfPromptPageObject(screen).open.tap();
  await browser.waitForURL(new RegExp(`^${serverOrigin}/read/`));
  await expect.poll(() => heldRestores).toBe(1);
  releaseRestores();

  await expect(browser).toHaveTitle(PAPER_TITLE, { timeout: 30_000 });
  await expect(browser).toHaveURL(new RegExp(`^${serverOrigin}/read/`));
  await browser.unrouteAll();
});
