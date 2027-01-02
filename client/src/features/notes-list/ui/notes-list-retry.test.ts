import { expect, it } from "vitest";
import { runOnTestServer } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { buildSharedNotesReferenceKey } from "@/features/sharing/types";
import { setupNotesList, SOURCES } from "./test-notes-list-app";

runOnTestServer();

const OWN_NOTES = "get_current_user_page_annotations_grouped";

type NotesApp = Awaited<ReturnType<typeof setupNotesList>>;

/** The second user shares the page and one note on it with the first user. */
async function shareNotes(app: NotesApp) {
  const { sql, page, externalId, firstUser, secondUser } = app;
  const sharedResourceId: string = crypto.randomUUID();
  // A page that several users saved has no owner.
  await sql.query(
    "update public.content_entities set user_id = null where id = $1",
    [page],
  );
  const { rows } = await sql.query<{ id: string }>(
    "insert into public.content_entities(user_id,type,metadata) values ($1,'annotation',$2) returning id",
    [secondUser.id, JSON.stringify({ content: { type: "doc", content: [] } })],
  );
  const sharedNote = rows[0]!.id;
  await sql.query(
    "insert into public.user_content_entities(user_id,content_id) values ($1,$2),($1,$3)",
    [secondUser.id, sharedNote, page],
  );
  await sql.query(
    "insert into public.content_entities_relationships(source_id,target_id) values ($1,$2)",
    [sharedNote, page],
  );
  await sql.query(
    `insert into public.shared_resources
       (id, owner_user_id, resource_type, resource_id, external_id, access_mode)
     values ($1, $2, 'library_entry', $3, $4, 'granted')`,
    [sharedResourceId, secondUser.id, page, externalId],
  );
  await sql.query(
    "insert into public.shared_resource_grants(shared_resource_id, grantee_user_id) values ($1, $2)",
    [sharedResourceId, firstUser.id],
  );
  return { sharedResourceId, sharedNote };
}

const sourceIds = ({ logic }: NotesApp) =>
  logic.state.sharedNoteSources.map(({ sharedResourceId }) => sharedResourceId);

it("loads failed notes again on a retry", async () => {
  const app = await setupNotesList();
  const { logic, note, noteIds } = app;
  const goOnline = app.failRequests(OWN_NOTES);
  await logic.initialize();
  expect(logic.state.notesLoadState).toBe("error");
  goOnline();

  await logic.retryLoads();

  expect(logic.state).toMatchObject({
    notesLoadState: "success",
    notesLoadError: null,
  });
  expect(noteIds()).toEqual([note]);
});

it("drops the failure of my notes when the reader selects another source", async () => {
  const app = await setupNotesList();
  const { logic } = app;
  const { sharedResourceId } = await shareNotes(app);
  const goOnline = app.failRequests(OWN_NOTES);
  await logic.initialize();
  expect(logic.state.notesLoadState).toBe("error");
  goOnline();

  await logic.selectSharedNoteSource(sharedResourceId);

  expect(logic.state).toMatchObject({
    notesLoadState: "pristine",
    notesLoadError: null,
    selectedSharedSourceNotesLoadState: "success",
  });
});

it("loads only the failed shared sources again on a retry", async () => {
  const app = await setupNotesList();
  const { logic, cloud, paths } = app;
  await logic.initialize();
  expect(sourceIds(app)).toEqual([]);
  // Another user shares the page while it is open.
  const { sharedResourceId } = await shareNotes(app);
  cloud.setMockResponse(SOURCES, async () => {
    throw new TypeError("Failed to fetch");
  });
  await logic.refreshSharedNoteSourcesForCurrentContent();
  expect(logic.state.sharedNoteSourcesLoadState).toBe("error");
  app.answerOnServer(SOURCES);
  paths.length = 0;

  await logic.retryLoads();

  expect(paths).not.toContain(OWN_NOTES);
  expect(logic.state.sharedNoteSourcesLoadState).toBe("success");
  expect(sourceIds(app)).toEqual([sharedResourceId]);
});

it("loads the failed notes of the selected shared source again on a retry", async () => {
  const app = await setupNotesList();
  const { logic, globalLogic, page } = app;
  const { sharedResourceId, sharedNote } = await shareNotes(app);
  await logic.initialize();
  const goOnline = app.failRequests(OWN_NOTES);
  await logic.selectSharedNoteSource(sharedResourceId);
  expect(logic.state.selectedSharedSourceNotesLoadState).toBe("error");
  goOnline();

  await logic.retryLoads();

  expect(logic.state).toMatchObject({
    selectedSource: { type: "sharedResource", sharedResourceId },
    selectedSharedSourceNotesLoadState: "success",
  });
  const key = buildSharedNotesReferenceKey({
    sharedResourceId,
    contentId: page,
  });
  expect(
    globalLogic.state.referencesByContentEntityId[key]?.contentEntityIds.map(
      ({ id }) => id,
    ),
  ).toEqual([sharedNote]);
});
