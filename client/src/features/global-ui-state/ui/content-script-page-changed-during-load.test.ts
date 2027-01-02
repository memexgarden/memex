import { expect, it } from "vitest";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { generateDeterministicCurrentPageIds } from "./current-page-id";
import { setupSharedContentScriptApp } from "./test-fixtures/shared-read-app";

const PAGE_URL = "https://en.wikipedia.org/wiki/Hypertext";

it("loads the notes of a saved page that changed while its status was read", async () => {
  const { firstUser, holdNext, logic, modules, sql } =
    await setupSharedContentScriptApp({ url: PAGE_URL, initialize: false });
  const externalId = getContentIdForUrl(PAGE_URL);
  const { contentId: pageId } = await generateDeterministicCurrentPageIds(
    firstUser.id,
    { contentType: "web", externalId },
  );
  const {
    rows: [note],
  } = await sql.query<{ id: string }>(
    "with page as (insert into public.content_entities (id, user_id, type, external_id, metadata) values ($1, $2, 'web', $3, jsonb_build_object('url', $4::text))) insert into public.content_entities (user_id, type, metadata) values ($2, 'annotation', '{\"content\":{\"type\":\"doc\",\"content\":[]}}') returning id",
    [pageId, firstUser.id, externalId, PAGE_URL],
  );
  await sql.query(
    "insert into public.user_content_entities (user_id, content_id, content_type) values ($1, $2, 'web'), ($1, $3, 'annotation')",
    [firstUser.id, pageId, note.id],
  );
  await sql.query(
    "insert into public.content_entities_relationships (source_id, target_id) values ($1, $2)",
    [note.id, pageId],
  );
  const status = holdNext("get_personal_page_status");

  const initialized = logic.initialize();
  await status.reached;
  const page = () => logic.state.contentEntities[pageId];
  await expect.poll(() => page()?.unsaved).toBe(true);
  modules.pageInteractions.events.emitDetached({
    type: "contentEntitiesChanged",
    entityIds: [pageId],
  });
  await expect.poll(() => page()?.unsaved).not.toBe(true);
  status.release();
  await initialized;

  await expect
    .poll(() => logic.state.contentEntities[note.id])
    .toMatchObject({ type: "annotation" });
});
