import type { JSONContent } from "@tiptap/core";
import type { LegacyChatMessageEntity as ChatMessageEntity } from "@app/common/features/ai-chat/types";
import { appendPromptTemplateToDraftContent } from "./chat-content-helpers";
import { hasMeaningfulEditorContent } from "./chat-message-helpers";
import type { AIChatOperationContext } from "./ai-chat-operation-context";

type DraftReadContext = Pick<
  AIChatOperationContext,
  "deps" | "getEditorCacheId"
>;

export function getDraftEditor(ctx: DraftReadContext, messageId: number) {
  return ctx.deps.globalLogic.getEditor?.(
    ctx.getEditorCacheId(messageId.toString()),
  );
}

export function readDraftContent(
  ctx: DraftReadContext,
  draft: ChatMessageEntity,
): JSONContent {
  return (
    getDraftEditor(ctx, Number(draft.id))?.getEditorJSONState() ?? draft.content
  );
}

export function setDraftContent(
  ctx: DraftReadContext & Pick<AIChatOperationContext, "getState" | "setState">,
  messageId: number,
  content: JSONContent,
): void {
  getDraftEditor(ctx, messageId)?.setContent(content);
  ctx.setState({
    messages: ctx
      .getState()
      .messages.map((message) =>
        message.id === messageId ? { ...message, content } : message,
      ),
  });
}

/** Puts text that was not sent back before the text typed since then. */
export function putBackIntoDraft(
  ctx: DraftReadContext & Pick<AIChatOperationContext, "getState" | "setState">,
  content: JSONContent,
): void {
  const draft = ctx.getState().messages.at(-1);
  if (!draft || draft.llmMessage != null) return;
  const typed = readDraftContent(ctx, draft);
  setDraftContent(
    ctx,
    Number(draft.id),
    hasMeaningfulEditorContent(typed)
      ? appendPromptTemplateToDraftContent(content, typed)
      : content,
  );
}

/**
 * The messages from before a send that failed, with the text that the user
 * typed since then. `sentDraft` is the draft that was sent; a queued message
 * goes back to the queue instead.
 */
export function restoreMessagesWithLiveDraft(
  ctx: DraftReadContext & Pick<AIChatOperationContext, "getState">,
  messages: ChatMessageEntity[],
  sentDraft?: JSONContent,
): ChatMessageEntity[] {
  const live = ctx.getState().messages.at(-1);
  const restored = messages.at(-1);
  if (!live || live.llmMessage != null || !restored) return messages;
  const typed = readDraftContent(ctx, live);
  // A saved message was sent again, so the draft below it was cut off.
  if (restored.llmMessage != null) {
    return [...messages, { ...live, content: typed }];
  }
  if (sentDraft && !hasMeaningfulEditorContent(typed)) return messages;
  const content = sentDraft
    ? appendPromptTemplateToDraftContent(sentDraft, typed)
    : typed;
  getDraftEditor(ctx, Number(restored.id))?.setContent(content);
  return [...messages.slice(0, -1), { ...restored, content }];
}

/** The draft below a message that is sent now, with the text typed in it. */
export function readNextDraft(
  ctx: DraftReadContext & Pick<AIChatOperationContext, "getState">,
  messageId: number,
  /** The message comes from the queue, not from the draft. */
  isQueued: boolean,
): ChatMessageEntity {
  const newDraftId = messageId + 2;
  const { messages } = ctx.getState();
  const draft = messages.at(-1);
  // A queued follow-up is sent from the queue, not from the draft, so
  // the user's draft moves on to the next composer, as in T3 Code.
  if (
    !draft ||
    draft.llmMessage != null ||
    (draft.id === messageId && !isQueued)
  ) {
    return { id: newDraftId, content: { type: "doc", content: [] } };
  }
  return {
    // The same ID keeps the editor and its focus. Only a draft directly after
    // the sent message moves, because the reply takes its ID.
    id: Math.max(draft.id, newDraftId),
    content: readDraftContent(ctx, draft),
  };
}
