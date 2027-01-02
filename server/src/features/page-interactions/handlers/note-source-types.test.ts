import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, it } from "vitest";
import type { ContentType } from "@app/common/features/page-interactions/types";
import { createTestBackend } from "../../core/tests/api";
import {
  NOTE_TEXT,
  setupStoredPageSaves,
  TIMEOUT_MS,
} from "./test-stored-page-saves";

// This table exercises the link after ingestion. The provider and the file
// format are outside this test. Each source gets a fresh database identity.
const sources = {
  web: true,
  substack: true,
  substackPublication: true,
  pdf: true,
  youtube: true,
  youtubeShorts: true,
  youtubeChannel: true,
  twitter: true,
  twitterProfile: true,
  instagram: true,
  instagramProfile: true,
  linkedin: true,
  linkedinProfile: true,
  linkedinCompany: true,
  tiktok: true,
  rumble: true,
  rumbleChannel: true,
  facebook: true,
  pinterest: true,
  reddit: true,
  subreddit: true,
  book: true,
  audiobook: true,
  chatgpt: true,
  claude: true,
  image: true,
  transcribedMedia: true,
  chatThread: true,
  annotation: "Replies link to their parent note directly.",
  selector: "A highlight belongs to its target and is tested with its note.",
} satisfies Record<ContentType, true | string>;

it.each(
  Object.entries(sources)
    .filter(([, supported]) => supported === true)
    .map(([type]) => type),
)(
  "links a note that arrives during a %s save",
  async (type) => {
    const backend = await createTestBackend();
    const test = await setupStoredPageSaves(backend);
    const user = await test.newUser();
    const externalId = randomUUID();
    const pageId = randomUUID();
    const draftId = randomUUID();
    const noteId = randomUUID();
    const requestId = randomUUID();
    const { db } = backend;
    await db.query(
      "insert into public.content_processing_requests(id,user_id,original_payload) values($1,$2,$3)",
      [
        requestId,
        user.id,
        JSON.stringify({ data: { type, external_id: externalId } }),
      ],
    );
    const seen = Promise.withResolvers<void>();
    const list = test.contentProcessing.listSourceSaves.bind(
      test.contentProcessing,
    );
    test.contentProcessing.listSourceSaves = (...args) =>
      list(...args).pipe(
        Effect.tap((rows) =>
          Effect.sync(() => {
            if (rows.some((row) => row.id === requestId)) seen.resolve();
          }),
        ),
      );
    const note = test.saveForReceipt(user, {
      data: {
        id: noteId,
        type: "annotation",
        text: NOTE_TEXT,
        content: {
          type: "doc",
          content: [
            { type: "memex-reference", attrs: { contentId: draftId } },
            { type: "paragraph", content: [{ type: "text", text: NOTE_TEXT }] },
          ],
        },
        tag_ids: [],
      },
      sourcePage: { externalId, contentId: draftId },
      relatedContentIds: [draftId],
      skipEnrichmentScheduling: true,
    });
    expect(await note.receipt).toMatchObject({ ok: true });
    await Promise.race([
      seen.promise,
      note.finished.then(() => {
        throw new Error("The note finished before its source");
      }),
    ]);
    await db.query(
      "insert into public.content_entities(id,type,external_id,metadata) values($1,$2,$3,'{}')",
      [pageId, type, externalId],
    );
    await db.query(
      "insert into public.user_content_entities(content_id,user_id) values($1,$2)",
      [pageId, user.id],
    );
    await db.query(
      "update public.content_processing_requests set content_entity_id=$1,fetch_status='completed',overall_status='completed' where id=$2",
      [pageId, requestId],
    );
    await note.finished;
    const links = await db.query(
      "select target_id, c.type from public.content_entities_relationships l left join public.content_entities c on c.id=l.target_id where l.source_id=$1 and relationship_type='reference' and c.type is distinct from 'selector'",
      [noteId],
    );
    expect(links.rows).toEqual([{ target_id: pageId, type }]);
    expect(await test.noteContent(noteId)).toMatchObject({
      content: [{ attrs: { contentId: pageId } }, {}],
    });
  },
  TIMEOUT_MS,
);
