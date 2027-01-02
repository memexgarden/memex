import { expect } from "e2e";
import {
  test,
  siteCopies,
  withLibraryOffline,
} from "../../../extension/fixtures.ts";
import { AddContentPageObject } from "../../../page-objects/add-content-page-object.ts";

const items = {
  linkedin: siteCopies.linkedin,
  linkedinProfile: siteCopies.linkedinProfile,
  linkedinCompany: siteCopies.linkedinCompany,
  rumble: siteCopies.rumble,
  rumbleChannel: siteCopies.rumbleChannel,
  image:
    "https://upload.wikimedia.org/wikipedia/commons/thumb/c/c6/Sourdough_Bread_Loaf.jpg/500px-Sourdough_Bread_Loaf.jpg",
  web: "https://en.wikipedia.org/wiki/Plate_tectonics",
  pdf: "https://arxiv.org/pdf/2302.13971",
  substack: siteCopies.substack,
  twitterProfile: "https://x.com/BecomingCritter",
  claude: siteCopies.claude,
  chatgpt: siteCopies.chatgpt,

  twitter: "https://x.com/i/status/2042103586167955910",
  youtube: "https://www.youtube.com/watch?v=eRsGyueVLvQ",
  youtubeShorts: "https://www.youtube.com/shorts/qO_k1cFiMBM",
  youtubeChannel: siteCopies.youtubeChannel,
  instagram: siteCopies.instagram,
  instagramProfile: siteCopies.instagramProfile,
  tiktok: siteCopies.tiktok,
  reddit:
    "https://www.reddit.com/r/Supplements/comments/1n7e3n9/largest_summary_of_supplements_for_depression/",
  subreddit: "https://www.reddit.com/r/pkms/",
  facebook:
    "https://www.facebook.com/sam.rosen.56/posts/pfbid02znC2yHeD8WbfB3FMVKYELfaig6kxdyBeV5wsKT8SuQ7MZDs8evcPtoVgkzVVWieol",
};
for (const [type, url] of Object.entries(items)) {
  test(
    "Retry saves the stored " + type + " link when library writes recover",
    async ({
      app,
      screen,
      browser,
      extensionNamespace,
      isolatedSignedInExtension: account,
      extensionDb,
    }) => {
      const dashboard = new AddContentPageObject(app, screen);
      const rows = () =>
        extensionDb.query<{
          id: string;
          fetch_status: string;
          last_error_message: string;
          original_payload: { data: { url: string } };
          type: string | null;
        }>(
          `select r.id, r.fetch_status,r.last_error_message,r.original_payload,c.type
    from content_processing_requests r
    left join user_content_entities l on l.content_id=r.content_entity_id and l.user_id=r.user_id
    left join content_entities c on c.id=l.content_id
    where r.user_id=$1 and r.original_payload->'data'->>'url'=$2 and r.parent_request_id is null`,
          [account.id, url],
        );
      await dashboard.goto();
      await withLibraryOffline(extensionNamespace, account.id, async () => {
        await dashboard.importUrls(url);
        await expect
          .poll(async () => (await rows()).map((r) => r.fetch_status))
          .toEqual(["failed"]);
        // The dashboard also sends a failed save again by itself. Only the
        // button may save it here.
        await browser.route(
          "**/api/v1/functions/save-content-entity",
          (route) =>
            route.request.postData?.includes(
              "retryFailedSaveContentProcessingRequest",
            )
              ? route.continue()
              : route.abort(),
        );
        await browser.reload();
        await dashboard.openFailedSaves();
        await expect(dashboard.failedSave(url)).toBeVisible();
      });
      const [failed] = await rows();
      expect(failed).toMatchObject({
        last_error_message: expect.stringMatching(/\S/),
        original_payload: { data: { url } },
      });
      await dashboard.retryFailedSave(url);
      await expect
        .poll(
          async () => (await rows()).map((r) => [r.id, r.fetch_status, r.type]),
          { timeout: 30000 },
        )
        .toEqual([[failed!.id, "completed", type]]);
      await expect(dashboard.failedSave(url)).toBeHidden();
    },
  );
}
