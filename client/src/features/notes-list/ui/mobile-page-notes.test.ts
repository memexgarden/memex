import { expect, it } from "vitest";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import { setupLogicTest } from "@/features/core/tests/full-application";
import { buildTestEntitlements } from "@/features/global-ui-state/ui/test-fixtures/content-script-harness";
import { watchCloudCalls } from "@/features/global-ui-state/ui/test-fixtures/cloud-call-watch";
import {
  runOnTestServer,
  seedOwnNote,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { openSidebarView } from "@/features/mobile-sidebar-page/ui/test-fixtures/mobile-sidebar-page-harness";
import { getNotesListSelectionModel } from "../utils/notes-list-selection-model";
import { NotesListLogic } from "./notes-list-logic";

runOnTestServer();

it("shows stored notes immediately on each mobile open and keeps them scoped to the page and account", async () => {
  const shared = await setupSharedReadApp({
    entitlements: buildTestEntitlements(),
  });
  const { page, note } = await seedOwnNote(shared);
  const url = "https://www.rfc-editor.org/rfc/rfc9309.html";
  await shared.sql.query(
    "update public.content_entities set external_id = $1, metadata = $2 where id = $3",
    [getContentIdForUrl(url), JSON.stringify({ url }), page],
  );
  const other = await seedOwnNote(shared);
  const { rows } = await shared.sql.query<{ id: string; resource_id: string }>(
    `insert into public.shared_resources
       (owner_user_id, resource_type, resource_id, external_id, access_mode)
     select user_id, 'library_entry', id, external_id, 'granted'
     from public.content_entities where id in ($1, $2)
     returning id, resource_id`,
    [page, other.page],
  );
  const currentShare = rows.find((share) => share.resource_id === page)!.id;
  const copy = crypto.randomUUID();
  const wrongType = crypto.randomUUID();
  await shared.sql.query(
    `with copies as (
       insert into public.content_entities (id, user_id, type, metadata, external_id)
       values ($1,$3,'web','{}',$4), ($2,$3,'substack','{}',$4)
       returning id, user_id, external_id
     ), entries as (
       insert into public.user_content_entities (user_id, content_id)
       select user_id, id from copies
     ), links as (
       insert into public.shared_resources
         (owner_user_id, resource_type, resource_id, external_id, access_mode)
       select user_id, 'library_entry', id, external_id, 'granted' from copies
       returning id
     )
     insert into public.shared_resource_grants (shared_resource_id, grantee_user_id)
     select id, $5 from links`,
    [
      copy,
      wrongType,
      shared.secondUser.id,
      getContentIdForUrl(url),
      shared.firstUser.id,
    ],
  );
  const lookup = "list-shared-note-sources-for-content";
  shared.answerOnServer(lookup);
  const server = watchCloudCalls(shared);
  const pending = server.holdRequest(lookup);
  const { app, globalLogic, uiServices, bgModules } =
    await openSidebarView(shared);
  app.openPage({ url, documentKey: "rfc9309" });
  await expect.poll(() => globalLogic.state.currentContentEntity).toBe(page);

  const inputs = (contentEntityId: string) => ({
    events: globalLogic.events,
    uiCapabilities: createAppUICapabilities(),
    currentUserId: globalLogic.state.user?.id,
    hasAuthSession: globalLogic.state.hasAuthSession,
    contentEntityId,
  });
  const open = async (id: string, currentUserId = shared.firstUser.id) => {
    const { logic } = await setupLogicTest(
      { skipInitialization: true },
      () =>
        new NotesListLogic({
          globalLogic,
          services: uiServices,
          bgModules,
          initialInputs: { ...inputs(id), currentUserId },
        }),
    );
    return logic;
  };
  const firstFrame = (logic: NotesListLogic, id: string) => {
    const { state } = globalLogic;
    return getNotesListSelectionModel({
      props: {},
      state: logic.state,
      notesRenderModelReadyKey: null,
      contentEntities: state.contentEntities,
      referencesByContentEntityId: logic.state.loadedAccess
        ? state.referencesByContentEntityId
        : {},
      notesLoadStateByContentEntityId: state.notesLoadStateByContentEntityId,
      resolvedContentEntity: state.contentEntities[id],
      resolvedContentEntityId: id,
      currentUserId: state.user?.id,
    });
  };

  const reconnect = shared.failRequests(
    "get_current_user_page_annotations_grouped",
  );
  const first = await open(page);
  expect(firstFrame(first, page)).toMatchObject({
    noteIds: [note],
    notesContentEntitySetLoadState: "success",
  });
  expect(
    firstFrame(first, page).sourceCounts.sharedNotesCountByResourceId,
  ).toEqual({ [currentShare]: 1 });
  expect(server.calls).toContain(lookup);
  await first.initialize();
  expect(firstFrame(first, page).noteIds).toEqual([note]);
  const sourceIds = (logic: NotesListLogic) =>
    logic.state.sharedNoteSources.map((source) => source.resourceId).toSorted();
  expect(sourceIds(first)).toEqual([page]);
  await pending.reached;
  pending.fail(new Error("Source discovery interrupted"));
  await expect.poll(() => first.state.sharedNoteSourcesLoadState).toBe("error");
  expect(firstFrame(first, page).noteIds).toEqual([note]);
  // KeepAliveActivity hides and reactivates the existing Notes list.
  first.receiveActive(false);
  expect(server.calls.filter((name) => name === lookup)).toHaveLength(1);
  first.receiveActive(true);
  expect(firstFrame(first, page).noteIds).toEqual([note]);
  await expect.poll(() => sourceIds(first)).toEqual([page, copy].toSorted());
  first.receiveActive(false);
  first.receiveActive(true);
  expect(sourceIds(first)).toEqual([page, copy].toSorted());
  expect(first.state.sharedNoteSourcesLoadState).toBe("success");
  await first.cleanup();
  const next = await open(page);
  expect(firstFrame(next, page).noteIds).toEqual([note]);
  expect(sourceIds(next)).toEqual([page, copy].toSorted());
  await next.initialize();
  expect(firstFrame(next, page).noteIds).toEqual([note]);
  expect(next.state.sharedNoteSourcesLoadState).toBe("success");
  expect(server.calls.filter((name) => name === lookup)).toHaveLength(2);
  reconnect();

  const otherAccount = await open(page, shared.secondUser.id);
  expect(firstFrame(otherAccount, page).noteIds).toEqual([]);

  app.openPage({
    url: "https://www.rfc-editor.org/rfc/rfc9110.html",
    documentKey: "rfc9110",
  });
  await expect.poll(() => globalLogic.state.pageReadyForStorageOps).toBe(true);
  const secondPage = globalLogic.state.currentContentEntity!;
  expect(secondPage).not.toBe(page);
  expect(firstFrame(await open(page), page).noteIds).toEqual([]);
  next.receiveInputs(inputs(secondPage));
  expect(firstFrame(next, secondPage)).toMatchObject({
    noteIds: [],
    shouldShowEmptyNotesPlaceholder: true,
  });
}, 30_000);

it("lists the people who joined a collaborative link and keeps a changed share for the next open", async () => {
  const shared = await setupSharedReadApp({
    entitlements: buildTestEntitlements(),
  });
  const { page } = await seedOwnNote(shared);
  const url = "https://www.rfc-editor.org/rfc/rfc9309.html";
  await shared.sql.query(
    "update public.content_entities set external_id = $1, metadata = $2 where id = $3",
    [getContentIdForUrl(url), JSON.stringify({ url }), page],
  );
  const { rows } = await shared.sql.query<{ id: string }>(
    `insert into public.shared_resources
       (owner_user_id, resource_type, resource_id, external_id, access_mode, public_token, public_token_hash)
     select user_id, 'library_entry', id, external_id, 'public_link_contribute', id::text, md5(id::text)
     from public.content_entities where id = $1 returning id`,
    [page],
  );
  await shared.sql.query(
    "insert into public.shared_resource_grants (shared_resource_id, grantee_user_id, role) values ($1, $2, 'viewer')",
    [rows[0].id, shared.secondUser.id],
  );
  shared.answerOnServer("list-shared-note-sources-for-content");
  const { app, globalLogic, uiServices, bgModules } =
    await openSidebarView(shared);
  app.openPage({ url, documentKey: "rfc9309" });
  await expect.poll(() => globalLogic.state.currentContentEntity).toBe(page);
  const open = async () => {
    const { logic } = await setupLogicTest(
      {},
      () =>
        new NotesListLogic({
          globalLogic,
          services: uiServices,
          bgModules,
          initialInputs: {
            events: globalLogic.events,
            uiCapabilities: createAppUICapabilities(),
            currentUserId: globalLogic.state.user?.id,
            hasAuthSession: globalLogic.state.hasAuthSession,
            contentEntityId: page,
          },
        }),
    );
    return logic;
  };

  const first = await open();
  await expect
    .poll(() =>
      first.state.sharedNoteSources[0]?.participants.map(
        ({ userId }) => userId,
      ),
    )
    .toEqual([shared.firstUser.id, shared.secondUser.id]);

  await shared.sql.query(
    "update public.shared_resources set title = 'Reading group' where id = $1",
    [rows[0].id],
  );
  await first.refreshSharedNoteSourcesForCurrentContent();
  await first.cleanup();
  expect((await open()).state.sharedNoteSources).toMatchObject([
    { sharedResourceId: rows[0].id, title: "Reading group" },
  ]);
}, 30_000);
