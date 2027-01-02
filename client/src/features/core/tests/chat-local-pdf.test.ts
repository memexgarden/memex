import { expect, it } from "vitest";
import { Effect } from "effect";
import { prepareAgentReferenceContextEffect } from "@/features/ai-chat/ui/chat-unsaved-references";
import { runOnTestServer } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { openLocalPdf } from "./test-local-pdf";

runOnTestServer();

it("selects the uploaded local PDF when starting a chat after a failed lookup", async () => {
  const { globalLogic, library, hasPdfFile, uiServices } =
    await openLocalPdf(true);
  const prepared = await Effect.runPromise(
    prepareAgentReferenceContextEffect({
      editorContentJson: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "memex-inline-reference",
                attrs: { contentId: globalLogic.state.currentContentEntity },
              },
            ],
          },
        ],
      },
      includeCurrentPage: true,
      globalLogic,
      liveGlobalState: globalLogic.state,
      services: uiServices,
      signal: new AbortController().signal,
      resolveContentEntityByAnyId: (id) =>
        globalLogic.state.contentEntities[id],
      getCurrentPageContentId: () => globalLogic.state.currentContentEntity,
    }),
  );
  expect(prepared.unsavedReferences).toEqual([]);
  const [pdf] = await library();
  expect(await hasPdfFile(pdf.id)).toBe(true);
  expect(
    prepared.editorContentJson.content?.[0]?.content?.[0]?.attrs?.contentId,
  ).toBe(pdf.id);
  expect(prepared.additionalSelectedContentIds).toEqual([pdf.id]);
}, 30_000);
