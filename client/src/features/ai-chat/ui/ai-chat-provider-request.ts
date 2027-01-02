import { extractReferencesFromTiptapJSON } from "@app/common/features/core/utils/content/extract-references-from-tiptap";
import type { ProviderOwnedChatSourcePreparationInput } from "@app/common/features/ai-chat/types";
import type { AIChatStreamRequest } from "../logic/types";
import type { AIChatOperationContext } from "./ai-chat-operation-context";
import { normalizeRuntimeReferenceId } from "./ai-chat-references";
import { extractPlainTextFromEditorNode } from "./chat-message-helpers";

type RequestReferences = Pick<
  AIChatStreamRequest,
  "additionalSelectedContentIds" | "editorContentJson" | "unsavedReferences"
>;

export function getAgentPrompt(request: AIChatStreamRequest): string {
  const prompt = extractPlainTextFromEditorNode(request.editorContentJson)
    .trim()
    .replace(/^User Request:\s*/i, "");
  return prompt || "Continue.";
}

function getAgentSelectedContentIds(request: RequestReferences): string[] {
  const { referenceContentIds } = extractReferencesFromTiptapJSON({
    content: request.editorContentJson.content ?? [],
  });
  const unsavedReferenceIds = new Set(
    request.unsavedReferences?.map(
      (reference) => reference.clientReferenceId,
    ) ?? [],
  );
  return [
    ...new Set([
      ...referenceContentIds.filter(
        (contentId) => !unsavedReferenceIds.has(contentId),
      ),
      ...(request.additionalSelectedContentIds ?? []),
    ]),
  ];
}

/** The references of a message, for the background that saves and reads them. */
export function getReferencePreparationInput(
  ctx: Pick<AIChatOperationContext, "deps" | "resolveContentEntityByAnyId">,
  request: RequestReferences,
  preparationId: string,
): ProviderOwnedChatSourcePreparationInput {
  const { referenceContentIds } = extractReferencesFromTiptapJSON({
    content: request.editorContentJson.content ?? [],
  });
  const unsavedReferences = request.unsavedReferences ?? [];
  const unsavedReferenceIds = new Set(
    unsavedReferences.map((reference) => reference.clientReferenceId),
  );
  return {
    preparationId,
    selectedContentIds: getAgentSelectedContentIds(request).map((contentId) => {
      const entity = ctx.resolveContentEntityByAnyId(contentId);
      const targetId = (entity as { target_id?: unknown } | undefined)
        ?.target_id;
      return entity?.type === "selector" && typeof targetId === "string"
        ? normalizeRuntimeReferenceId(ctx, targetId)
        : normalizeRuntimeReferenceId(ctx, contentId);
    }),
    selectedUnsavedReferenceIds: [
      ...new Set([
        ...referenceContentIds.filter((id) => unsavedReferenceIds.has(id)),
        ...unsavedReferences
          .filter((reference) => reference.isCurrentPage)
          .map((reference) => reference.clientReferenceId),
      ]),
    ],
    unsavedReferences,
  };
}
