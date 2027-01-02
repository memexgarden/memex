import { expect } from "e2e";
import { test } from "../../../extension/fixtures.ts";
import { forgetStoredVideo } from "../../../extension/stored-video-fixtures.ts";
import { AddContentPageObject } from "../../../page-objects/add-content-page-object.ts";
import { LibraryPageObject } from "../../../page-objects/library-page-object.ts";
import { ViewerPageObject } from "../../../page-objects/viewer-page-object.ts";

// The provider answers from recordings of this video, with its full transcript.
const VIDEO_ID = "DIa0MYJzM5I";
const TITLE =
  "From skeptic to true believer: How OpenClaw changed my life | Claire Vo";
const CHANNEL = "Lenny's Podcast";
const CHANNEL_ID = "UC6t1O76G0jYXOAoYCm153dA";
const FIRST_WORDS = "with OpenClaw. You started off as one of";
// Said once, late in the video. The title and the description do not have it.
const SPOKEN_WORD = "shakespearean";

for (const [type, address] of [
  ["youtube", `https://www.youtube.com/watch?v=${VIDEO_ID}`],
  ["youtubeShorts", `https://www.youtube.com/shorts/${VIDEO_ID}`],
] as const) {
  test(
    `a saved ${type} link gets its channel, transcript, summary and picture text, and is found by a spoken word`,
    { timeout: 240_000 },
    async ({
      app,
      screen,
      isolatedSignedInExtension: account,
      extensionNamespace,
      extensionDb,
    }) => {
      await forgetStoredVideo(extensionNamespace, VIDEO_ID);
      const addContent = new AddContentPageObject(app, screen);
      const library = new LibraryPageObject(app, screen);
      await addContent.goto();
      await addContent.importUrls(address);

      const request = async () =>
        (
          await extensionDb.query(
            `select overall_status,fetch_status,enrichment_status,indexing_status,last_error_message as error
 from content_processing_requests
 where user_id=$1 and original_payload->'data'->>'url'=$2 and parent_request_id is null`,
            [account.id, address],
          )
        )[0];
      await expect.poll(request, { timeout: 120_000 }).toEqual({
        overall_status: "completed",
        fetch_status: "completed",
        enrichment_status: "completed",
        indexing_status: "completed",
        error: null,
      });
      await expect(addContent.cardTitles(TITLE)).toHaveCount(1);

      const [video] = await extensionDb.query<{ id: string; metadata: object }>(
        `select c.id,c.type,c.external_id,c.lifecycle_status,c.metadata
 from content_entities c join user_content_entities l on l.content_id=c.id
 where l.user_id=$1 and c.external_id=$2`,
        [account.id, VIDEO_ID],
      );
      expect(video).toMatchObject({
        type,
        metadata: {
          title: TITLE,
          channel_title: CHANNEL,
          media: [
            {
              summary: { en: expect.stringContaining(`[0:00] ${FIRST_WORDS}`) },
              thumbnail: { description: expect.stringMatching(/\S/) },
              transcript_ref: { languages: ["en"] },
            },
          ],
        },
      });
      expect(
        await extensionDb.query(
          "select metadata->>'title' as title from content_entities where type='youtubeChannel' and external_id=$1",
          [CHANNEL_ID],
        ),
      ).toEqual([{ title: CHANNEL }]);

      await library.searchUntilShown(SPOKEN_WORD, TITLE);
      await expect(library.card(TITLE)).toBeVisible();

      const viewer = new ViewerPageObject(app, screen);
      await viewer.open(video!.id);
      await expect(await viewer.searchTranscript(SPOKEN_WORD)).toBeVisible();
    },
  );
}
