import { randomUUID } from "node:crypto";
import type { Browser } from "@e2e-dev/web";
import {
  requireOk,
  type TestAccount,
  userHeaders,
} from "./fixtures-backend.ts";

// Recorded video and transcript from server/database/seed/landing-demo-youtube-summary.sql.
export async function videoNote(
  account: TestAccount,
  browser: Browser,
  withTranscript: boolean,
) {
  const headers = await userHeaders(account);
  async function save(
    data: Record<string, unknown>,
    relatedContentIds?: string[],
  ) {
    const { entity } = await requireOk<{ entity: { id: string } }>(
      "/api/v1/functions/save-content-entity",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          data,
          relatedContentIds,
          skipEnrichmentScheduling: true,
        }),
        operation: "Save prerequisite " + data.type,
      },
    );
    return entity.id;
  }
  const external_id = "jM-b5-uD6jU";
  const target_id = "aa8974e1-936a-5f44-a8f3-c4b5c9df5dc8";
  await requireOk("/api/v1/functions/save-user-library-entry", {
    method: "POST",
    headers,
    body: JSON.stringify({ contentEntityId: target_id }),
    operation: "Add video to library",
  });
  const selector = {
    type: "selector",
    target_id,
    external_id,
  };
  const transcript = withTranscript
    ? await save({
        ...selector,
        id: randomUUID(),
        selector_type: "transcript_chunk",
        start_time: 436.139,
        end_time: 475.8,
        text: "reaction it's water that cools the fuel and water that Shields us from the radiation",
      })
    : undefined;
  const range = await save({
    id: randomUUID(),
    ...selector,
    selector_type: "media_range",
    start_time: 492,
    end_time: 500,
  });
  const ref = (contentId: string) => ({
    type: "memex-reference",
    attrs: { contentId },
  });
  const id = await save(
    {
      type: "annotation",
      id: randomUUID(),
      private: false,
      text: "Replay this exchange.",
      content: {
        type: "doc",
        content: [
          ...(transcript ? [ref(transcript)] : []),
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Replay " },
              ref(range),
              { type: "text", text: " this exchange." },
            ],
          },
        ],
      },
    },
    transcript ? [transcript, range] : [range],
  );
  // Opening /note directly redirects to the reader. A host page embeds the card.
  await browser.route("**/embedded-note-host", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<iframe title="Shared note" src="/note/${id}" style="width:100%;max-width:640px;height:640px;border:0"></iframe>`,
    }),
  );
}
