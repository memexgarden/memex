import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { ProviderNotConfiguredError } from "@app/common/features/self-hosting/types";
import { createEnrichment } from "../../content-enrichment/logic/test-paid-enrichment";
import { createTestBackend } from "../../core/tests/api";
import { UnreadableImageError } from "../services/types";
import { enrichImageContent } from "./enrich-image-content";

it("says that a stored image has no source instead of calling it enriched", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const image = await createEnrichment({
    backend,
    saved: { type: "image", isShared: true, metadata: {} },
    faults: {},
  });
  const before = await image.readRow();

  expect(await enrichImageContent({ entity_id: image.id }, image.deps)).toEqual(
    {
      success: true,
      updated: false,
      message: "Skipped: the image has no source address or uploaded file",
    },
  );

  expect(await image.readRow()).toEqual(before);
  expect(image.calls.descriptions).toBe(0);
}, 60_000);

it.each([
  {
    name: "keeps an image whose address the server cannot read",
    failure: new UnreadableImageError("The address has no raster image"),
    isKept: true,
  },
  {
    name: "keeps an image on a server without an AI key",
    failure: new ProviderNotConfiguredError("openrouter"),
    isKept: true,
  },
  {
    name: "reports an image that did not load this time",
    failure: new Error("Connection lost"),
    isKept: false,
  },
])(
  "$name",
  async ({ failure, isKept }) => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const image = await createEnrichment({
      backend,
      saved: {
        type: "image",
        isShared: false,
        metadata: { original_url: "https://example.com/diagram.svg" },
      },
      faults: {},
    });
    image.deps.services.images.fetchRemoteImageForAnalysis = () =>
      Effect.fail(failure);
    const before = await image.readRow();

    const result = enrichImageContent({ entity_id: image.id }, image.deps);

    if (isKept) {
      expect(await result).toMatchObject({ success: true });
      expect(await image.readRow()).toMatchObject({
        metadata: { description: "Saved image" },
      });
    } else {
      await expect(result).rejects.toThrow(failure.message);
      expect(await image.readRow()).toEqual(before);
    }
  },
  60_000,
);
