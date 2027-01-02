import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import {
  CONTENT_BODIES_STORAGE_BUCKET,
  type ContentBodyRef,
} from "@app/common/features/content-bodies/types";
import { withMemexApiRequests } from "@app/common/features/core/utils/instance/api-client-fetch";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import capture from "../../../../../testing/e2e/captures/wikipedia-crumpet.json";
import { ContentBodyStorage } from "../../content-bodies/storage/content-body-storage";
import { loadYoutubeTweetReferenceFixture } from "../../youtube/testing/fixtures";
import { createTestBackend } from "../tests/api";
import { createPageInteractionsStorage } from "./create-page-interactions-storage";
import { openObjectStorage } from "./object-storage";

const { url } = capture.request;
const html = gunzipSync(
  readFileSync(
    new URL(
      `../../../../../testing/e2e/captures/${capture.response.gzipBodyFile}`,
      import.meta.url,
    ),
  ),
).toString("utf8");
const transcript = {
  en: loadYoutubeTweetReferenceFixture().transcriptSegments,
};

it("stores a new page without its bodies, which object storage keeps", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const user = await backend.createUser();
  const objects = openObjectStorage({
    publicOrigin: backend.stack.baseUrl,
    serviceKey: backend.stack.serviceRoleKey,
    fetch: withMemexApiRequests(fetch, [backend.stack.baseUrl]),
  });
  const contentBodies = new ContentBodyStorage(objects);
  const storage = createPageInteractionsStorage({
    db: backend.serviceClient,
    getServerTimestamp: () => Date.now(),
    contentBodies,
  });

  const saved = await storage.saveContentEntity({
    userId: user.id,
    data: {
      type: "web",
      external_id: url,
      url,
      html,
      media: [{ type: "video", transcript }],
    } as unknown as ContentEntity,
  });
  onTestFinished(async () => {
    await backend.db.query(
      "delete from public.content_entities where id = $1",
      [saved.contentEntityId],
    );
  });

  const { rows } = await backend.db.query<{
    metadata: {
      html_ref: ContentBodyRef;
      media: Array<{ transcript_ref: ContentBodyRef }>;
    };
  }>("select metadata from public.content_entities where id = $1", [
    saved.contentEntityId,
  ]);
  expect(saved.isNew).toBe(true);
  expect(rows).toHaveLength(1);
  const [{ metadata }] = rows;
  const transcriptRef = metadata.media[0].transcript_ref;
  onTestFinished(async () => {
    await objects.objectStorage.remove({
      bucket: CONTENT_BODIES_STORAGE_BUCKET,
      paths: [metadata.html_ref.path, transcriptRef.path],
    });
  });
  expect(metadata).not.toHaveProperty("html");
  expect(metadata.media[0]).not.toHaveProperty("transcript");
  const read = (ref: ContentBodyRef) =>
    Effect.runPromise(contentBodies.readBodyEffect(ref));
  expect(await read(metadata.html_ref)).toBe(html);
  expect(JSON.parse(await read(transcriptRef))).toEqual(transcript);
}, 60_000);
