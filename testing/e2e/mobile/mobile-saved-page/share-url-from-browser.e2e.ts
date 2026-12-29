// Workflow: share-url-from-other-app-saves-it (testing/e2e/coverage-plan/mobile.md).
import { describe } from "@e2e-dev/mobile";
import { expect } from "e2e";
import {
  appId,
  launchSignedIn,
  platform,
  test,
  type TestAccount,
} from "../fixtures.ts";
import type { BackendProbe } from "../../fixtures.ts";
import { AndroidImageSharePageObject } from "../../page-objects/mobile/android-image-share-page-object.ts";
import { BrowserSharePageObject } from "../../page-objects/mobile/browser-share-page-object.ts";
import { MobileDashboardPageObject } from "../../page-objects/mobile/mobile-dashboard-page-object.ts";
import { SavedScreenPageObject } from "../../page-objects/mobile/saved-screen-page-object.ts";

// A real, stable public science article, shared from the device's browser.
const ARTICLE_URL = "https://en.wikipedia.org/wiki/Mitochondrion";

// A photo that was deleted before Memex reads it.
const DELETED_IMAGE = "content://media/external/images/media/999991";
const PHOTO_NAME = "memex-shared-photo.png";

interface LibraryEntry {
  content_id: string;
}
interface SavedEntity {
  id: string;
  metadata: {
    url?: string;
    normalized_url?: string;
    title?: string;
    source_title?: string;
  };
}
interface ProcessingRequest {
  id: string;
  content_entity_id: string | null;
}

async function savedEntities(backend: BackendProbe, account: TestAccount) {
  const entries = await backend.rows<LibraryEntry>(
    account,
    "user_content_entities",
  );
  if (entries.length === 0) return [];
  return backend.rows<SavedEntity>(account, "content_entities", {
    id: `in.(${entries.map((entry) => entry.content_id).join(",")})`,
  });
}

describe("share a link from the browser into Memex", () => {
  test("the shared page is saved once, the saved screen opens, and the page is in the library", async ({
    app,
    device,
    screen,
    accounts,
    backend,
  }) => {
    const account = await accounts.create();
    const browser = new BrowserSharePageObject(screen, device);
    const savedScreen = new SavedScreenPageObject(screen);
    await launchSignedIn(app, device, screen, account);
    expect(await savedEntities(backend, account)).toHaveLength(0);

    await browser.sharePage(ARTICLE_URL);

    // The share opened the app on its saved screen.
    await expect(savedScreen.savedHeading).toBeVisible({ timeout: 60_000 });
    await expect(savedScreen.noteField).toBeVisible();
    await expect(savedScreen.addTagsButton).toBeVisible();
    await expect(savedScreen.annotatePageButton).toBeVisible({
      timeout: 90_000,
    });

    // Persisted: exactly one library entry, for the shared URL, with its
    // processing request.
    await expect
      .poll(async () => (await savedEntities(backend, account)).length, {
        timeout: 90_000,
      })
      .toBe(1);
    const [entity] = await savedEntities(backend, account);
    expect(entity!.metadata.normalized_url ?? entity!.metadata.url).toContain(
      "en.wikipedia.org/wiki/Mitochondri",
    );
    const requests = await backend.rows<ProcessingRequest>(
      account,
      "content_processing_requests",
      { content_entity_id: `eq.${entity!.id}` },
    );
    expect(requests.length).toBeGreaterThanOrEqual(1);

    // Back on the dashboard, the library shows the saved page by its
    // stored (live) title.
    await savedScreen.backToDashboardButton.tap();
    await expect(screen.getByText(entity!.metadata.title!)).toBeVisible({
      timeout: 60_000,
    });

    if (platform !== "android") return;
    // Neither of these images may close the open app, be saved or stop the
    // next share. Memex can open the second one by its path, but another app
    // cannot give access to a path.
    const imageShare = new AndroidImageSharePageObject(screen);
    const dashboard = new MobileDashboardPageObject(screen);
    const openProcess = imageShare.appProcessId();
    for (const address of [DELETED_IMAGE, imageShare.createReadableFile()]) {
      await imageShare.shareToMemex(address);
      await device.openApp(appId);
      await expect(dashboard.searchField).toBeVisible();
      expect(imageShare.appProcessId()).toBe(openProcess);
    }
    // The library shows the page and then the photo, whose card has no title.
    await expect(dashboard.cardNotesButtons).toHaveCount(1);
    await imageShare.shareToMemex(imageShare.createPhoto(PHOTO_NAME));
    await expect
      .poll(
        async () =>
          (await savedEntities(backend, account)).some(
            ({ metadata }) => metadata.source_title === PHOTO_NAME,
          ),
        { timeout: 60_000 },
      )
      .toBe(true);
    expect(await savedEntities(backend, account)).toHaveLength(2);
    await expect(dashboard.cardNotesButtons).toHaveCount(2, {
      timeout: 60_000,
    });
  });
});
