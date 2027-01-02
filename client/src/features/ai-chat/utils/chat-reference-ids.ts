import { getMentionedContentIds } from "@/features/core/utils/mentioned-content-ids";
import type { AIChatState } from "../ui/ai-chat-logic-types";

/** The ids of the content that the messages, the draft and the citations name. */
export function getChatReferenceIds({
  existingReferenceIds,
  messages,
  referenceMap,
}: Pick<
  AIChatState,
  "existingReferenceIds" | "messages" | "referenceMap"
>): Set<string> {
  return new Set([
    ...existingReferenceIds,
    ...Object.keys(referenceMap),
    ...messages.flatMap(({ content }) => getMentionedContentIds(content)),
  ]);
}
