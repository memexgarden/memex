/**
 * One flow for each content type, from the link to the finished item: the
 * server gets the content, the AI steps run, the search finds the item by a
 * word of its content and the reader opens it. A stored item of a public site
 * belongs to everyone, so another test can have saved it before. The checks
 * therefore read the finished item and not the steps of this one request.
 *
 * YouTube has its own file, save-youtube-video. Books and uploads are in
 * save-outbox/saved-content-becomes-searchable.
 */
import { expect } from "e2e";
import { test, siteCopies } from "../../../extension/fixtures.ts";
import { AddContentPageObject } from "../../../page-objects/add-content-page-object.ts";
import { ExtensionSidebarPageObject } from "../../../page-objects/extension-sidebar-page-object.ts";
import { LibraryPageObject } from "../../../page-objects/library-page-object.ts";
import { ViewerPageObject } from "../../../page-objects/viewer-page-object.ts";

type Item = {
  address: string;
  /** A word that only this item has, from the content that the server got. */
  word: string;
  /** The stored fields that show what the server and the AI added. */
  has: { title?: string; [field: string]: unknown };
  /** What the reader shows: a part of the text, or the document itself. */
  opens?: string | "picture" | "pages" | "title";
};

const describedPicture = {
  description: expect.stringMatching(/Description: \S/),
};
const summary = expect.stringMatching(/\S/);

const links: Record<string, Item> = {
  web: {
    address: "https://en.wikipedia.org/wiki/Plate_tectonics",
    opens: "Plate tectonics",
    word: "lithosphere",
    has: { title: "Plate tectonics - Wikipedia", summary },
  },
  substack: {
    address: siteCopies.substack,
    opens: "A window box",
    word: "calendula",
    has: { title: "Window garden", summary },
  },
  pdf: {
    address: "https://arxiv.org/pdf/2302.13971",
    opens: "pages",
    word: "transformer",
    has: { title: "LLaMA: Open and Efficient Foundation Language Models" },
  },
  image: {
    address:
      "https://upload.wikimedia.org/wikipedia/commons/thumb/c/c6/Sourdough_Bread_Loaf.jpg/500px-Sourdough_Bread_Loaf.jpg",
    opens: "picture",
    word: "illustration",
    has: describedPicture,
  },
  "twitter with a picture": {
    address: "https://x.com/i/status/2042103586167955910",
    opens: "correct and based",
    word: "based",
    has: { author_name: "critter", summary, media: [describedPicture] },
  },
  "twitter with a video": {
    address: "https://x.com/i/status/2003467669782032737",
    opens: "We rebuilt Memex",
    word: "Christmas",
    has: {
      media: expect.arrayContaining([
        expect.objectContaining({
          type: "video",
          transcript_ref: expect.objectContaining({ languages: ["en"] }),
        }),
      ]),
    },
  },
  twitterProfile: {
    address: siteCopies.twitterProfile,
    word: "critter",
    has: { author_name: "critter", media: [describedPicture] },
  },
  instagram: {
    address: siteCopies.instagram,
    word: "bryanjohnson",
    has: {
      caption: "it’s #1",
      summary,
      media: expect.arrayContaining([
        expect.objectContaining(describedPicture),
      ]),
    },
  },
  instagramProfile: {
    address: siteCopies.instagramProfile,
    word: "Husband",
    has: { summary, media: [describedPicture] },
  },
  facebook: {
    address: siteCopies.facebookPost,
    opens: "We planted calendula",
    word: "exuberant",
    has: {
      author_name: "Sam Rosen",
      summary,
      media: expect.arrayContaining([
        expect.objectContaining(describedPicture),
      ]),
    },
  },
  tiktok: {
    address: siteCopies.tiktok,
    opens: "Author",
    word: "competitors",
    has: {
      media: [
        {
          summary: { en: expect.stringContaining("[0:00] I wanna talk about") },
          thumbnail: describedPicture,
          transcript_ref: { languages: ["en"] },
        },
      ],
    },
  },
  linkedin: {
    address: siteCopies.linkedin,
    word: "orchestration",
    has: {
      text: expect.stringContaining("A team of cheap AI models"),
      summary,
    },
  },
  linkedinProfile: {
    address: siteCopies.linkedinProfile,
    word: "Chauhan",
    has: { title: "Shawn Chauhan", summary },
  },
  linkedinCompany: {
    address: siteCopies.linkedinCompany,
    word: "AgentX",
    has: { title: "AgentX AI", summary },
  },
  reddit: {
    address:
      "https://www.reddit.com/r/Supplements/comments/1n7e3n9/largest_summary_of_supplements_for_depression/",
    opens: "reading list",
    word: "depression",
    has: {
      title: "Largest summary of supplements for depression",
      summary,
      comments: expect.arrayContaining([
        expect.objectContaining({
          text: expect.stringContaining("proven to help with depression"),
        }),
      ]),
    },
  },
  subreddit: {
    address: "https://www.reddit.com/r/Supplements/",
    opens: "Show us your sources",
    word: "dietary",
    has: { title: "Supplements", summary },
  },
  rumble: {
    address: siteCopies.rumble,
    word: "fireworks",
    has: { author_name: "Reuters", summary },
  },
  rumbleChannel: {
    address: siteCopies.rumbleChannel,
    word: "Reuters",
    has: { title: "Reuters", summary },
  },
  youtubeChannel: {
    address: siteCopies.youtubeChannel,
    // The recorded page of YouTube stays empty without its server.
    opens: "title",
    word: "economy",
    has: { title: "Money & Macro", summary },
  },
};

const SAVED_ITEM = `
  select c.id, c.type, c.lifecycle_status as status, c.metadata
  from content_entities c join user_content_entities l on l.content_id = c.id
  where l.user_id = $1 and c.type = $2`;
type SavedItem = {
  id: string;
  type: string;
  status: string;
  metadata: object;
};

for (const [
  name,
  { address, word, has, opens = "Window garden" },
] of Object.entries(links)) {
  const type = name.split(" ")[0]!;
  test(
    `a saved ${name} link is processed, found by its content and opens`,
    { timeout: 240_000 },
    async ({
      app,
      browser,
      screen,
      isolatedSignedInExtension: account,
      extensionDb,
    }) => {
      const addContent = new AddContentPageObject(app, screen);
      const library = new LibraryPageObject(app, screen, browser);
      const viewer = new ViewerPageObject(app, screen, browser);
      await addContent.goto();
      await addContent.importUrls(address);

      const item = async () =>
        (await extensionDb.query<SavedItem>(SAVED_ITEM, [account.id, type]))[0];
      await expect
        .poll(async () => (await item())?.status, { timeout: 120_000 })
        .toBe("indexing-done");
      const saved = (await item())!;
      expect(saved.metadata).toMatchObject(has);
      expect(
        await extensionDb.query(
          "select last_error_message from content_processing_requests where user_id=$1 and overall_status='failed'",
          [account.id],
        ),
      ).toEqual([]);

      await library.searchUntilItemShown(word, saved.id);
      await expect(library.item(saved.id)).toBeVisible();
      await library.search("tardigrade");
      await expect(library.item(saved.id)).toBeHidden();

      await viewer.open(saved.id);
      const wait = { timeout: 30_000 };
      if (opens === "pages")
        await expect(viewer.nextPageButton).toBeVisible(wait);
      else if (opens === "picture")
        await expect(viewer.documentPicture).toBeVisible(wait);
      else if (opens === "title")
        await expect.poll(() => browser.title(), wait).toContain(has.title);
      else await expect(viewer.documentBody).toContainText(opens, wait);
    },
  );
}

// The server cannot read a private chat from its address. The extension sends
// the text of the open page.
for (const type of ["chatgpt", "claude"] as const) {
  test(
    `a ${type} chat saved from its page is found by a word of the conversation`,
    { timeout: 180_000 },
    async ({
      app,
      browser,
      screen,
      extension,
      isolatedSignedInExtension: account,
      extensionDb,
    }) => {
      await extension.openWebsite(browser, siteCopies[type]);
      await browser.keyboard.press("Alt+n");
      const sidebar = new ExtensionSidebarPageObject(extension.inPage(browser));
      await sidebar.savePage.tap();
      await expect(sidebar.deleteSavedPage).toBeVisible();

      const item = async () =>
        (await extensionDb.query<SavedItem>(SAVED_ITEM, [account.id, type]))[0];
      await expect
        .poll(async () => (await item())?.status, { timeout: 60_000 })
        .toBe("indexing-done");
      const { id } = (await item())!;

      const library = new LibraryPageObject(app, screen, browser);
      await library.goto();
      await library.searchUntilItemShown("calendula", id);
      await expect(library.item(id)).toBeVisible();
    },
  );
}
