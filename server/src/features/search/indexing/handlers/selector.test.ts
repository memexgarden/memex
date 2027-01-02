import { loadFacebookTomBilyeuPostFixture } from "@app/common/features/testing/utils/facebook-fixtures";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { pointBackendCodeAtNamespace } from "../../../auto-tagging/testing/test-ai-prompt-rules";
import { createTestBackend, type TestBackend } from "../../../core/tests/api";
import { runBoundaryEffect } from "../../../core/utils/boundary-effect";
import { indexContentEffect } from "../../handlers/index-content";
import { createTestContent } from "../../logic/test-indexed-content";

const QUOTE =
  loadFacebookTomBilyeuPostFixture().expected.text.split("\n\n")[0]!;

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
  pointBackendCodeAtNamespace(backend);
});

afterAll(() => backend.close());

it.each([
  ["No-op: selector content has no searchable text", "", true],
  ["No-op: selector has no owner", QUOTE, false],
  ["No-op: selector has no parent content", QUOTE, true],
])(
  "says why it indexed nothing: %s",
  async (message, quote, hasOwner) => {
    const highlight = await createTestContent(backend, "selector", {
      selector_type: "text_selector",
      quote,
    });
    onTestFinished(async () => {
      // Without an owner, the highlight stays after its account.
      await backend.db.query(
        "delete from public.content_entities where id = $1",
        [highlight.contentId],
      );
    });
    if (!hasOwner)
      await backend.db.query(
        "update public.content_entities set user_id = null where id = $1",
        [highlight.contentId],
      );
    const { deps, embedded } = highlight.startProcess();

    const result = await runBoundaryEffect(
      indexContentEffect({ content_entity_id: highlight.contentId }, deps),
    );

    expect(result).toMatchObject({ embeddingUpdated: false, message });
    expect(embedded).toEqual([]);
    const { rows } = await backend.db.query(
      `select search_chunk_id from public.content_search_chunk_anchors
       where selector_content_entity_id = $1`,
      [highlight.contentId],
    );
    expect(rows).toEqual([]);
  },
  60_000,
);
