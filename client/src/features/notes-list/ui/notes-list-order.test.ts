import { expect, it } from "vitest";
import { runOnTestServer } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { getNotesListSelectionModel } from "../utils/notes-list-selection-model";
import { setupNotesList } from "./test-notes-list-app";

runOnTestServer();

it("lists the newest note first, also when its id sorts last", async () => {
  const app = await setupNotesList();
  const { globalLogic, logic, page, note, sql, firstUser } = app;
  const suffix = crypto.randomUUID().slice(8);
  const [middle, oldest, newest] = ["00000000", "88888888", "ffffffff"].map(
    (prefix) => prefix + suffix,
  );
  await sql.query("delete from public.content_entities where id = $1", [note]);
  for (const [id, createdAt] of [
    [middle, "2026-12-12T10:00:00Z"],
    [oldest, "2026-12-11T10:00:00Z"],
    [newest, "2026-12-13T10:00:00Z"],
  ]) {
    await sql.query(
      `insert into public.content_entities (id, user_id, type, metadata, created_at)
       values ($1, $2, 'annotation', '{"content":{"type":"doc","content":[]}}', $3)`,
      [id, firstUser.id, createdAt],
    );
    await sql.query(
      "insert into public.user_content_entities (user_id, content_id) values ($1, $2)",
      [firstUser.id, id],
    );
    await sql.query(
      "insert into public.content_entities_relationships (source_id, target_id) values ($1, $2)",
      [id, page],
    );
  }

  await logic.initialize();

  const { state } = globalLogic;
  const select = (notesRenderModelReadyKey: string | null) =>
    getNotesListSelectionModel({
      props: {},
      state: logic.state,
      notesRenderModelReadyKey,
      contentEntities: state.contentEntities,
      referencesByContentEntityId: state.referencesByContentEntityId,
      notesLoadStateByContentEntityId: state.notesLoadStateByContentEntityId,
      resolvedContentEntity: state.contentEntities[page],
      resolvedContentEntityId: page,
      currentUserId: firstUser.id,
    });
  expect(select(select(null).notesRenderModelKey).noteIds).toEqual([
    newest,
    middle,
    oldest,
  ]);
});
