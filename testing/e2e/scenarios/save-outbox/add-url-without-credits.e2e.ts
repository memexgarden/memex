import { describe } from "@e2e-dev/web";
import { expect } from "e2e";
import {
  setCredits,
  signIn,
  test,
  type BackendProbe,
  type TestAccount,
} from "../../fixtures.ts";
import { AddContentPageObject } from "../../page-objects/add-content-page-object.ts";

const PHOTOSYNTHESIS = "https://en.wikipedia.org/wiki/Photosynthesis";

/** The addresses of the content in the library of the account. */
async function savedUrls(backend: BackendProbe, account: TestAccount) {
  const entries = await backend.rows<{ content_id: string }>(
    account,
    "user_content_entities",
  );
  if (entries.length === 0) return [];
  const saved = await backend.rows<{ metadata: { url?: string } }>(
    account,
    "content_entities",
    { id: `in.(${entries.map((entry) => entry.content_id).join(",")})` },
  );
  return saved.map((entity) => entity.metadata.url);
}

// The browser tests use a self-hosted server, which takes no credits for a web
// page. The page must send the link and leave the decision to the server.
describe("add a URL without credits", () => {
  test("saves a web page that needs no credits on this server", async ({
    app,
    browser,
    screen,
    accounts,
    backend,
    evidence,
  }) => {
    const account = await accounts.create();
    await setCredits(account, 0);
    await signIn(app, browser, account);
    const addContent = new AddContentPageObject(app, screen);
    await addContent.goto();
    await expect(addContent.emptyLibraryMessage).toBeVisible();

    await addContent.importUrls(PHOTOSYNTHESIS);

    const card = addContent.card("Photosynthesis - Wikipedia");
    await expect(card).toBeVisible({ timeout: 60_000 });
    await evidence.capture("import-without-credits");
    expect(await savedUrls(backend, account)).toEqual([PHOTOSYNTHESIS]);

    await browser.reload();
    await expect(card).toBeVisible();
    await expect(addContent.failedSavesButton).toBeHidden();
  });
});
