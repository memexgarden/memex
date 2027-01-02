import { expect, it } from "vitest";
import {
  buildAnnotationEntity,
  buildPageEntity,
} from "@/features/global-ui-state/ui/test-fixtures/global-ui-harness";
import { getNotesListSelectionModel } from "./notes-list-selection-model";

type Params = Parameters<typeof getNotesListSelectionModel>[0];

const page = buildPageEntity("Memex_(computer)");
const otherPage = buildPageEntity("As_We_May_Think");
const note = buildAnnotationEntity("note-1", "Bush describes the memex");

/** The notes of a page that loads its notes again in the background. */
const select = (shownPage: typeof page, notesRenderModelReadyKey: string) =>
  getNotesListSelectionModel({
    props: {},
    state: {
      selectedSource: { type: "my" },
      sharedNoteSources: [],
      annotationRelatedAnnotationsFilter: "replies",
      loadedAccess: null,
      notesLoadState: "pristine",
    } as unknown as Params["state"],
    notesRenderModelReadyKey,
    contentEntities: { [shownPage.id]: shownPage, [note.id]: note },
    referencesByContentEntityId: {
      [shownPage.id]: { contentEntityIds: [{ id: note.id }], tagIds: [] },
    },
    notesLoadStateByContentEntityId: { [shownPage.id]: "running" },
    resolvedContentEntity: shownPage,
    resolvedContentEntityId: shownPage.id,
    currentUserId: note.user_id,
  });

it("keeps the shown notes in the render that starts to load them again", () => {
  expect(select(page, `${page.id}:my:success`).noteIds).toEqual([note.id]);
});

it("waits with the notes of another page", () => {
  expect(select(otherPage, `${page.id}:my:success`).noteIds).toEqual([]);
});
