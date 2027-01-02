import { describe, expect, test } from "vitest";
import { mapSharedContentIdDeterministic } from "@app/common/features/core/utils/content/content-id-policy";
import { SaveInsufficientCreditsError } from "@app/common/features/entitlements/types";
import { ContentProcessingPendingError } from "../../content-processing/types";
import { createContentProcessingRequest } from "../../content-processing/utils/create-content-processing-request";
import {
  failCurrentContentProcessingStage,
  loadContentProcessingRequest,
  markContentProcessingPipelineCompleted,
  markContentProcessingStageCompleted,
} from "../../content-processing/utils/processing-requests";
import {
  saveContentEntity,
  saveContentEntityFunction,
} from "./save-content-entity-logic";
import {
  createTestSaveContentBackend,
  TEST_USER_ID,
} from "./test-save-content-backend";
import { useSaveContentDatabase } from "./test-save-content-database";

const content = useSaveContentDatabase();
const page = { type: "web", url: "https://en.wikipedia.org/wiki/Sourdough" };
const book = {
  type: "book",
  external_id: "isbn:9780142437247",
  isbn_13: ["9780142437247"],
};
const CREATE = "workflow.contentProcessing.createContentProcessingRequest";
const LOAD = "workflow.contentProcessing.loadContentProcessingRequest";
const COMPLETE =
  "workflow.contentProcessing.markContentProcessingStageCompleted";
const COMPLETE_ALL =
  "workflow.contentProcessing.markContentProcessingPipelineCompleted";
const RESOLVE = "workflow.resolveUnsavedReferencesForSave";
const RECORD = "workflow.failureInbox.recordAsyncIngestionFailure";
const CLEAR = "workflow.failureInbox.clearAsyncIngestionFailure";
const FAIL = "workflow.contentProcessing.failCurrentContentProcessingStage";
const readRequests = (userId = content.userId) =>
  content.query<{
    id: string;
    status: string;
    attempts: number;
    payload: { skipBilling?: boolean };
  }>(
    `select id, fetch_status as status, fetch_attempts as attempts,
            original_payload as payload
       from public.content_processing_requests
      where user_id = $1`,
    [userId],
  );
const request = (
  backend: ReturnType<typeof createTestSaveContentBackend>,
  payload: object,
) => saveContentEntityFunction(payload as never, backend.deps);

describe("a save request", () => {
  test("returns a ready YouTube video of the library with a completed request", async () => {
    const id = await mapSharedContentIdDeterministic({
      type: "youtube",
      externalId: "dQw4w9WgXcQ",
    });
    const video = {
      media: [
        { type: "video", transcript: { en: [{ text: "Hello", start: 0 }] } },
      ],
    };
    const respond = {
      "youtube.getYoutubeMetadataAndTranscriptForSave": async () => ({
        ...video,
        type: "youtube",
        external_id: "dQw4w9WgXcQ",
        title: "Never Gonna Give You Up",
      }),
    };
    const data = {
      type: "youtube",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    };
    const backend = content.createBackend({
      respond: {
        ...respond,
        [CREATE]: createContentProcessingRequest as never,
        [COMPLETE]: markContentProcessingStageCompleted as never,
        [COMPLETE_ALL]: markContentProcessingPipelineCompleted as never,
      },
    });
    await content.addContent({
      id,
      type: "youtube",
      externalId: "dQw4w9WgXcQ",
      metadata: await backend.deps.storage.contentBodies.offloadMetadataBodies(
        id,
        video,
      ),
      inLibrary: true,
    });

    const saved = await saveContentEntity({ data } as never, backend.deps);

    expect(saved).toMatchObject({ isNew: false, entity: { id } });
    expect(backend.namesOf(/^workflow/)).toEqual([
      CREATE,
      "workflow.sharing.ensurePublicSharedGrantForSaveRequest",
      COMPLETE,
      COMPLETE_ALL,
    ]);
    expect(
      await content.query(
        `select overall_status, current_stage, fetch_status, enrichment_status,
                indexing_status, auto_tagging_status, content_entity_id
           from public.content_processing_requests where user_id = $1`,
        [content.userId],
      ),
    ).toEqual([
      {
        overall_status: "completed",
        current_stage: "completed",
        fetch_status: "completed",
        enrichment_status: "skipped",
        indexing_status: "skipped",
        auto_tagging_status: "skipped",
        content_entity_id: id,
      },
    ]);
    const files = await content.readFiles();
    expect(files.map(({ text }) => JSON.parse(text))).toEqual([
      video.media[0].transcript,
    ]);

    await saveContentEntity({ data, tags: ["music"] } as never, backend.deps);
    expect(backend.inputsOf(CREATE)).toHaveLength(2);
  });

  test("clears the earlier failure of the content after a save", async () => {
    const backend = content.createBackend();

    await request(backend, { data: book });
    const [stored] = await content.readContent();

    expect(backend.inputsOf(CLEAR)).toEqual([
      expect.objectContaining({
        entityId: stored.id,
        userId: content.userId,
      }),
    ]);
  });

  test.each([
    [new SaveInsufficientCreditsError(), "SAVE_CONTENT_INSUFFICIENT_CREDITS"],
    [new Error("Provider is down"), "save-content-entity-failed"],
  ])("records a failed save for the user: %s", async (failure, failureCode) => {
    const backend = content.createBackend({
      respond: {
        [RESOLVE]: async () => {
          throw failure;
        },
      },
    });

    await expect(request(backend, { data: book })).rejects.toBe(failure);

    expect(backend.inputsOf(RECORD)).toEqual([
      expect.objectContaining({
        entityId: book.external_id,
        userId: content.userId,
        failureCode,
        failureMessage: failure.message,
      }),
    ]);
  });

  test("does not record a save that is still in progress as failed", async () => {
    const pending = new ContentProcessingPendingError("Busy", "id", "fetch", 1);
    const backend = content.createBackend({
      respond: {
        [RESOLVE]: async () => {
          throw pending;
        },
      },
    });

    await expect(request(backend, { data: book })).rejects.toBe(pending);
    expect(backend.inputsOf(RECORD)).toEqual([]);
  });

  test("lets only a backend service skip the billing", async () => {
    const payload = { data: book, skipBilling: true };
    const user = content.createBackend();
    const serviceUserId = await content.createUser();
    const service = content.createBackend({
      userId: serviceUserId,
      isServiceRequest: true,
    });

    await request(user, payload);
    await request(service, payload);

    const [ofUser] = await readRequests();
    const [ofService] = await readRequests(serviceUserId);
    expect(ofUser!.payload.skipBilling).toBeUndefined();
    expect(ofService!.payload.skipBilling).toBe(true);
  });

  test("refuses a request without a user", async () => {
    const backend = createTestSaveContentBackend({ userId: null });

    await expect(request(backend, { data: page })).rejects.toThrow(
      "Authentication required",
    );
    expect(backend.calls).toEqual([]);
  });

  test("fails the processing request when a save names references inside its data", async () => {
    const backend = content.createBackend();

    await expect(
      request(backend, { data: { ...book, unsavedReferences: [] } }),
    ).rejects.toThrow("must be provided at the top level");
    const [stored] = await readRequests();
    expect(backend.inputsOf(FAIL)).toEqual([
      expect.objectContaining({ requestId: stored!.id }),
    ]);
  });
});

describe("a repeated save request", () => {
  const stored = {
    id: "request-1",
    user_id: TEST_USER_ID,
    original_payload: { data: page },
  };
  const retry = {
    action: "retryFailedSaveContentProcessingRequest",
    processingRequestId: "request-1",
  };

  test("retries a failed request in place", async () => {
    const failing = content.createBackend({
      respond: {
        [FAIL]: failCurrentContentProcessingStage as never,
        [RESOLVE]: async () => {
          throw new Error("Provider is down");
        },
      },
    });
    await expect(request(failing, { data: book })).rejects.toThrow("is down");
    const [failed] = await readRequests();
    expect(failed).toMatchObject({ status: "failed", attempts: 1 });
    const backend = content.createBackend({
      respond: {
        [LOAD]: loadContentProcessingRequest as never,
        [COMPLETE]: markContentProcessingStageCompleted as never,
      },
    });

    const saved = await request(backend, {
      ...retry,
      processingRequestId: failed!.id,
    });

    expect(saved).toMatchObject({ jobId: failed!.id });
    expect(await readRequests()).toEqual([
      { ...failed, status: "completed", attempts: 2 },
    ]);
    expect(backend.inputsOf(CREATE)).toEqual([]);
  });

  test("does not retry the request of another user", async () => {
    const backend = createTestSaveContentBackend({
      respond: { [LOAD]: async () => ({ ...stored, user_id: "other" }) },
    });

    await expect(request(backend, retry)).rejects.toThrow(
      "Failed save request is no longer retryable",
    );
    expect(backend.namesOf(/^storage/)).toEqual([]);
  });
});
