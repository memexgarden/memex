import { loadFacebookTomBilyeuPostFixture } from "@app/common/features/testing/utils/facebook-fixtures";
import { expect, it, onTestFinished } from "vitest";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { createTestBackend } from "../../core/tests/api";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { indexContentEffect } from "../handlers/index-content";
import { createTestContent } from "../logic/test-indexed-content";
import { loadSearchPageChunkContexts } from "./search-page-chunk-contexts";

const { text } = loadFacebookTomBilyeuPostFixture().expected;

it("a page without preloaded passages reads them, and reports a failed read", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const post = await createTestContent(backend, "facebook", { text });
  const { deps } = post.startProcess();
  await runBoundaryEffect(
    indexContentEffect({ content_entity_id: post.contentId }, deps),
  );
  const { rows } = await backend.db.query<{ source: string; text: string }>(
    `select a.selector_content_entity_id as source, public.chunk_text(c) as text
     from public.content_search_chunks c
     join public.content_search_chunk_anchors a on a.search_chunk_id = c.id
     where c.content_entity_id = $1 order by c.ordinal limit 1`,
    [post.contentId],
  );
  const passage = rows[0]!;
  const reported: { error: unknown; context: unknown }[] = [];
  const backendSentry = Object.assign(
    Object.create(deps.services.backendSentry),
    {
      captureException: (error: unknown, details: { context: unknown }) =>
        reported.push({ error, context: details.context }),
    },
  );
  const loadPage = (sourceContentEntityId: string) =>
    runBoundaryEffect(
      loadSearchPageChunkContexts({
        deps: { ...deps, services: { ...deps.services, backendSentry } },
        includeChunkContext: true,
        pagedResultIds: new Set([post.contentId]),
        rerankChunkMatchContextsByResultId: {},
        preloadedChunkMatchContexts: undefined,
        executedSearch: { retrievalDebug: {} } as Parameters<
          typeof loadSearchPageChunkContexts
        >[0]["executedSearch"],
        chunkMatches: [
          {
            resultId: post.contentId,
            contentEntityId: post.contentId,
            sourceContentEntityId,
          },
        ],
      }),
    );

  const page = await loadPage(passage.source);
  expect(page.chunkMatchContextsByResultId).toMatchObject({
    [post.contentId]: [{ chunks: [{ text: passage.text }] }],
  });
  expect(reported).toEqual([]);

  // Postgres refuses to read an ID that is not a UUID.
  const failed = await loadPage("not-a-uuid");
  expect(failed.chunkMatchContextsByResultId).toEqual({});
  expect(reported).toMatchObject([
    { error: { code: "22P02" }, context: "search:page-chunks" },
  ]);
}, 60_000);
