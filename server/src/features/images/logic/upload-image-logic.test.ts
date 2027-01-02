import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { openObjectStorage } from "../../core/live/object-storage";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend } from "../../core/tests/api";
import { TestOpenRouterService } from "../../core/tests/test-open-router-service";
import { createTestBackendServices } from "../../core/tests/test-services";
import { TestBackendSentryService } from "../../error-handling/services/test-backend-sentry-service";
import { loadTiktokFixture } from "../../tiktok/testing/fixtures";
import { uploadImage } from "../handlers/upload-image";

const { description: sourceTitle, originCoverBytes } = loadTiktokFixture();

it("stores an image whose analysis fails and reports the failure", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const { id: userId } = await backend.createUser();
  const id = randomUUID();
  const path = `images/${userId}/${id}`;
  const { objectStorage } = openObjectStorage({
    publicOrigin: backend.stack.baseUrl,
    serviceKey: backend.stack.serviceRoleKey,
    fetch,
  });
  onTestFinished(async () => {
    await objectStorage.remove({ bucket: "images", paths: [path] });
  });

  const openRouter = new TestOpenRouterService();
  openRouter.setMockResponse("chat", () => {
    throw new Error("The model did not answer");
  });
  const sentry = new TestBackendSentryService();
  const services = createTestBackendServices({ openRouter });
  const deps = {
    ...setupDatabaseDeps({
      services: {
        ...services,
        backendSentry: sentry,
        images: {
          ...services.images,
          tryFetchTransformedImageAsset: () =>
            Effect.succeed({
              ok: true as const,
              bytesBase64: originCoverBytes.toString("base64"),
              mimeType: "image/jpeg",
            }),
        },
      },
    }),
    userId,
    request: new Request("https://memex.test/upload-image"),
    invokeRegisteredFunction: async () => ({ success: true }),
    backgroundTaskTracker: { track: () => undefined },
  } as unknown as FunctionHandlerDeps;

  await uploadImage(
    {
      id,
      bytesBase64: originCoverBytes.toString("base64"),
      mimeType: "image/jpeg",
      sourceTitle,
    },
    deps,
  );

  const { rows } = await backend.db.query(
    `select content.type, content.metadata->>'description' as description
       from public.user_content_entities entry
       join public.content_entities content on content.id = entry.content_id
      where entry.user_id = $1 and content.id = $2`,
    [userId, id],
  );
  expect(rows).toEqual([{ type: "image", description: sourceTitle }]);
  const { data } = await objectStorage.download({ bucket: "images", path });
  expect(Buffer.from(await data!.arrayBuffer())).toEqual(originCoverBytes);
  expect(sentry.reports).toMatchObject([
    {
      error: { message: "The model did not answer" },
      options: {
        context: "async-enrichment:image:analyze-image",
        extras: { entityId: id, userId },
      },
    },
  ]);
}, 60_000);
