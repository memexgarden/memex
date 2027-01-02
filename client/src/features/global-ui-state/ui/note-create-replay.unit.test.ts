// @vitest-environment happy-dom
import { Effect } from "effect";
import { expect, it } from "vitest";
import { WebChromeLocalStorage } from "@/features/local-storage/storage/web-chrome-local-storage";
import { GlobalUIBackgroundLogic } from "../logic/global-ui-background-logic";
import { GlobalUIStorage } from "../storage/global-ui-storage";
import {
  buildAnnotationEntity,
  buildPageEntity,
  buildTestUser,
  setupGlobalUILogicTest,
} from "./test-fixtures/global-ui-harness";

it("retries the waiting edit against only the revision of its replayed create", async () => {
  const owner = buildTestUser();
  const page = buildPageEntity("page-1");
  const created = buildAnnotationEntity("note-1", "Bake at 230 degrees", {
    user_id: owner.id,
    updated_at_iso: "2027-01-02T17:49:50.123456Z",
    updated_at: Date.parse("2027-01-02T17:49:50.123456Z"),
  });
  const edited = buildAnnotationEntity(
    created.id,
    "Bake at 250 degrees with steam",
  );
  const storage = new GlobalUIStorage({
    storage: new WebChromeLocalStorage({ storage: window.localStorage }),
    locks: process.getBuiltinModule("node:worker_threads").locks,
  });
  const { remoteInterface } = new GlobalUIBackgroundLogic({
    globalUIStorage: storage,
  } as never);
  const started = Promise.withResolvers<number>();
  const firstSave = Promise.withResolvers<void>();
  const retries: unknown[] = [];
  const open = () =>
    setupGlobalUILogicTest({
      initialUser: owner,
      remote: {
        globalUI: {
          getUnsavedAnnotationSaves: remoteInterface.getUnsavedAnnotationSaves,
          setUnsavedAnnotationSaves: remoteInterface.setUnsavedAnnotationSaves,
        },
        pageInteractions: {
          saveAnnotationWithRelationships: async (request: {
            draftSavedAt?: number;
          }) => {
            if (request.draftSavedAt !== undefined) {
              started.resolve(request.draftSavedAt);
              return firstSave.promise;
            }
            retries.push(request);
          },
          getReferencesForContentId: async () => ({
            contentEntities: [page, created],
            tagEntities: [],
            rootReferenceIds: [created.id],
            referencesByContentEntityId: {
              [page.id]: { contentEntityIds: [{ id: created.id }], tagIds: [] },
              [created.id]: { contentEntityIds: [{ id: page.id }], tagIds: [] },
            },
          }),
        },
      },
    });
  const { globalLogic } = await open();
  globalLogic.addContentEntitiesToCache([page]);
  const first = globalLogic.saveNoteToPage(
    created.content,
    page.id,
    created.id,
  );
  const savedAt = await started.promise;
  const second = globalLogic.saveNoteToPage(
    edited.content,
    page.id,
    created.id,
    true,
  );
  globalLogic.acceptAuthenticatedUser(buildTestUser({ id: "user-2" }));
  firstSave.reject(new Error("offline"));
  await Promise.all([first, second]);

  const replay = (time: number) =>
    Effect.runPromise(
      storage.removeDraft({
        userId: owner.id,
        annotationId: created.id,
        savedAt: time,
        createdRevisionIso: created.updated_at_iso,
      }),
    );
  await replay(savedAt - 1);
  expect(
    JSON.stringify(await storage.getUnsavedAnnotationSaves()),
  ).not.toContain(created.updated_at_iso);
  await replay(savedAt);
  const { globalLogic: reopened } = await open();
  reopened.addContentEntitiesToCache([page]);
  await reopened.loadNotesForContentId(page.id, true);
  expect(reopened.state.contentEntities[created.id]).toMatchObject({
    localSaveFailed: true,
    content: { content: expect.arrayContaining(edited.content.content!) },
  });
  await reopened.retryUnsavedAnnotationSaves([created.id]);
  expect(retries).toMatchObject([
    { expectedUpdatedAt: created.updated_at_iso },
  ]);
  expect(await storage.getUnsavedAnnotationSaves()).toBeNull();
});
