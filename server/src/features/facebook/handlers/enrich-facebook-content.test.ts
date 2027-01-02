import { expect, it, onTestFinished } from "vitest";
import { createEnrichment } from "../../content-enrichment/logic/test-paid-enrichment";
import { savedContent } from "../../content-enrichment/logic/test-saved-content";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { createTestBackend } from "../../core/tests/api";
import type { EnrichContentResult } from "../../core/utils/deferred-enrichment";
import { settleEnrichment } from "../../social-content/utils/test-settle-enrichment";
import facebookRoutes from "../function-routes.json";
import * as facebookHandlers from "./enrich-facebook-content";

type RouteHandler = (
  payload: { entity_id: string; waitForEnrichment: boolean },
  deps: FunctionHandlerDeps,
) => Promise<EnrichContentResult>;

it("enriches a stored post through the handler of its own route", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const post = await createEnrichment({
    backend,
    saved: await savedContent.facebook(),
    faults: {},
  });
  const { handler } = facebookRoutes["facebook-enrich-content"];
  const run = Reflect.get(facebookHandlers, handler) as RouteHandler;

  const { background } = await settleEnrichment(
    await run({ entity_id: post.id, waitForEnrichment: true }, post.deps),
  );

  expect(background).toMatchObject({ success: true, updated: true });
  expect(await post.storedResults()).toEqual({
    descriptions: 1,
    transcripts: 1,
    summaries: 1,
  });
}, 60_000);
