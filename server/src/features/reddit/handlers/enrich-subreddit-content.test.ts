import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import type { SubredditContentEntity } from "@app/common/features/page-interactions/types";
import {
  createEnrichment,
  type SavedContent,
} from "../../content-enrichment/logic/test-paid-enrichment";
import { savedContent } from "../../content-enrichment/logic/test-saved-content";
import { createTestBackend } from "../../core/tests/api";
import { TestOpenRouterService } from "../../core/tests/test-open-router-service";
import {
  createDeferredEnrichContentResult,
  type RecoverableEnrichContentOutput,
} from "../../core/utils/deferred-enrichment";
import { reportAsyncEnrichmentIssue } from "../../core/utils/async-enrichment-error-reporting";
import { loadTiktokFixture } from "../../tiktok/testing/fixtures";
import { settleEnrichment } from "../../social-content/utils/test-settle-enrichment";

/** The image server sends a recorded picture. */
const social = {
  fetchRemoteImageAsset: () =>
    Effect.succeed({
      bytes: loadTiktokFixture().avatarBytes,
      contentType: "image/jpeg",
    }),
};

/** The images are stored at the same time, so their errors have no order. */
const readErrors = (output?: RecoverableEnrichContentOutput) =>
  output?.recoverableError?.message.split("; ").toSorted();

/** The recorded subreddit, under an ID that no other test uses. */
async function enrichSubreddit(services: SavedContent["services"]) {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const saved = await savedContent.subreddit();
  const subredditId = `t5_${randomUUID()}`;
  const subreddit = await createEnrichment({
    backend,
    saved: {
      ...saved,
      isShared: true,
      metadata: { ...saved.metadata, subreddit_id: subredditId },
      services,
    },
    faults: {},
  });
  const { media = [] } = saved.metadata as SubredditContentEntity;
  expect(media.length).toBeGreaterThan(0);

  const result: {
    required?: RecoverableEnrichContentOutput;
    background: RecoverableEnrichContentOutput;
  } = await settleEnrichment(
    await subreddit.deps.contentEnrichmentWorkflow.enrichSubredditContent(
      { entity_id: subreddit.id, waitForEnrichment: true },
      subreddit.deps,
      {
        createDeferredEnrichContentResult,
        reportAsyncEnrichmentIssue,
      } as never,
    ),
  );
  const { metadata } = await subreddit.readRow();
  return {
    ...result,
    types: media.map(({ type }) => type),
    stored: (metadata as Partial<SubredditContentEntity>).media ?? [],
    storedImages: () =>
      Promise.all(
        media.map(({ type }) =>
          subreddit.hasImage(`${type}s/reddit/${subredditId}`),
        ),
      ),
  };
}

it("stores the images of a subreddit whose analysis fails, and says so", async () => {
  const openRouter = new TestOpenRouterService();
  openRouter.setMockResponse("chat", () => {
    throw new Error("no answer");
  });

  const { background, required, stored, storedImages, types } =
    await enrichSubreddit({ openRouter, social });

  const errors = types
    .map((type) => `Failed to analyze subreddit ${type}: no answer`)
    .toSorted();
  for (const output of [required, background]) {
    expect(output).toMatchObject({
      success: true,
      recoverableError: { stage: "subreddit-media-enrichment" },
    });
    expect(readErrors(output)).toEqual(errors);
  }
  expect(stored.map(({ type }) => type)).toEqual(types);
  expect(stored.filter((entry) => entry.description)).toEqual([]);
  expect(await storedImages()).toEqual(types.map(() => true));
}, 60_000);

it("keeps the descriptions when an image could not be stored, and says so", async () => {
  const { background, required, stored, storedImages, types } =
    await enrichSubreddit({
      social: { fetchRemoteImageAsset: () => Effect.fail(new Error("gone")) },
    });

  expect(required).toMatchObject({ success: true, updated: true });
  expect(required).not.toHaveProperty("recoverableError");
  expect(background).toMatchObject({ success: true, updated: true });
  expect(readErrors(background)).toEqual(
    types.map((type) => `Failed to store subreddit ${type}: gone`).toSorted(),
  );
  expect(stored.filter((entry) => entry.description)).toHaveLength(
    types.length,
  );
  expect(await storedImages()).toEqual(types.map(() => false));
}, 60_000);
