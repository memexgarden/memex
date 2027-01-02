import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import { extractReferencesFromTiptapJSON } from "@app/common/features/core/utils/content/extract-references-from-tiptap";
import type { JSONContent } from "@tiptap/core";
import { getEntityShareTitle } from "@/features/core/utils/content-entity";
import { emitErrorToContentScript } from "@/features/core/live/content-script/events";
import { EMPTY_DOC } from "./chat-content-helpers";
import {
  editorNodeHasStructuredReferences,
  extractPlainTextFromEditorNode,
  hasMeaningfulEditorContent,
} from "./chat-message-helpers";
import type { QueuedFollowUpMessage } from "./ai-chat-logic-types";
import { getDraftEditor, setDraftContent } from "./ai-chat-draft-content";
import type { AIChatOperationContext } from "./ai-chat-operation-context";
import { setEditMode } from "./ai-chat-message-editing";
import { getReferencePreparationInput } from "./ai-chat-provider-request";
import {
  prepareAgentReferenceContext,
  sendMessageEffect,
} from "./ai-chat-send-message";
import { holdPageReload } from "./ai-chat-unsaved-input";
import { getLiveGlobalState } from "./ai-chat-view-source";

export type AIChatFollowUpQueueContext = Pick<
  AIChatOperationContext,
  | "deps"
  | "fields"
  | "getEditorCacheId"
  | "getInputs"
  | "getSignal"
  | "getState"
  | "resolveContentEntityByAnyId"
  | "setState"
>;

/**
 * The text of a follow-up in the queue. A draft with only references shows
 * their titles.
 */
function describeFollowUp(
  ctx: Pick<AIChatOperationContext, "resolveContentEntityByAnyId">,
  content: JSONContent | undefined,
): string {
  const text = extractPlainTextFromEditorNode(content).trim();
  if (text || !content || !hasMeaningfulEditorContent(content)) return text;
  const { referenceContentIds } = extractReferencesFromTiptapJSON({
    content: content.content ?? [],
  });
  const titles = [...referenceContentIds].flatMap((id) => {
    const entity = ctx.resolveContentEntityByAnyId(id);
    return (entity && getEntityShareTitle(entity)?.trim()) || [];
  });
  return titles.join(", ") || "Reference";
}

function enqueueFollowUpMessage(
  ctx: Pick<
    AIChatOperationContext,
    | "deps"
    | "getEditorCacheId"
    | "getState"
    | "resolveContentEntityByAnyId"
    | "setState"
  >,
  messageId: number,
): string | null {
  const { instantStart, isStreaming, messages } = ctx.getState();
  const draftMessage = messages.at(-1);
  if (
    !(isStreaming || instantStart) ||
    !draftMessage ||
    draftMessage.id !== messageId ||
    draftMessage.llmMessage != null
  ) {
    return null;
  }

  const content = getDraftEditor(ctx, messageId)?.getEditorJSONState();
  const preview = describeFollowUp(ctx, content);

  if (!content || !preview) {
    return null;
  }

  const queuedMessageId = generateUUID();
  setDraftContent(ctx, messageId, {
    type: "doc",
    content: [],
  } satisfies JSONContent);
  ctx.setState({
    queuedFollowUpMessages: [
      ...ctx.getState().queuedFollowUpMessages,
      {
        id: queuedMessageId,
        content,
        prompt: preview,
        preview: preview.replace(/\s+/g, " "),
      },
    ],
  });
  return queuedMessageId;
}

/**
 * Sends the follow-up draft while a reply streams, as T3 Code's composer
 * does (ported from bb18f08c resolveComposerDispatchMode): it steers the
 * running reply by default when the provider can take steering, and
 * queues otherwise; the alternate send (Mod+Enter, Mod-click) does the
 * other one, and always queues when the reply cannot be steered.
 */
export function sendFollowUpWhileRunning(
  ctx: AIChatFollowUpQueueContext,
  messageId: number,
  alternate: boolean,
): void {
  const canSteer = ctx.getState().activeRunSupportsSteering;
  const steers = canSteer && !alternate;
  if (!steers) {
    enqueueFollowUpMessage(ctx, messageId);
    return;
  }
  // Queues the draft and sends it into the running reply at once. When the
  // reply cannot take it, it stays queued.
  const queuedMessageId = enqueueFollowUpMessage(ctx, messageId);
  if (queuedMessageId == null) return;
  void steerQueuedFollowUpMessage(ctx, queuedMessageId).catch((error) =>
    handleQueuedFollowUpSteeringError(ctx, error),
  );
}

export function steerNextQueuedFollowUpMessage(
  ctx: AIChatFollowUpQueueContext,
): Promise<void> {
  const nextMessage = ctx.getState().queuedFollowUpMessages[0];
  return nextMessage
    ? steerQueuedFollowUpMessage(ctx, nextMessage.id)
    : Promise.resolve();
}

function reorderQueuedFollowUpMessage(
  ctx: Pick<AIChatOperationContext, "getState" | "setState">,
  sourceId: string,
  targetId: string,
): void {
  if (sourceId === targetId) {
    return;
  }

  const messages = [...ctx.getState().queuedFollowUpMessages];
  const sourceIndex = messages.findIndex((message) => message.id === sourceId);
  const targetIndex = messages.findIndex((message) => message.id === targetId);
  if (sourceIndex < 0 || targetIndex < 0) {
    return;
  }

  const [message] = messages.splice(sourceIndex, 1);
  messages.splice(targetIndex, 0, message);
  ctx.setState({ queuedFollowUpMessages: messages });
}

export function dropQueuedFollowUp(
  ctx: Pick<AIChatOperationContext, "getState" | "setState">,
  event: {
    preventDefault: () => void;
    dataTransfer: { getData: (format: string) => string };
  },
  targetId: string,
): void {
  event.preventDefault();
  const sourceId = event.dataTransfer.getData("text/plain");
  if (sourceId) reorderQueuedFollowUpMessage(ctx, sourceId, targetId);
}

/** Opens the menu that moves a queued message without a drag. */
export function openQueuedFollowUpMenu(
  ctx: Pick<AIChatOperationContext, "setState">,
  messageId: string,
  target: HTMLElement,
): void {
  ctx.setState({ queuedFollowUpMenu: { messageId, target } });
}

export function closeQueuedFollowUpMenu(
  ctx: Pick<AIChatOperationContext, "setState">,
): void {
  ctx.setState({ queuedFollowUpMenu: null });
}

export function moveQueuedFollowUp(
  ctx: Pick<AIChatOperationContext, "getState" | "setState">,
  messageId: string,
  direction: "up" | "down",
): void {
  const messages = ctx.getState().queuedFollowUpMessages;
  const index = messages.findIndex((message) => message.id === messageId);
  if (index < 0) return;
  const neighbor = messages[direction === "up" ? index - 1 : index + 1];
  if (neighbor) reorderQueuedFollowUpMessage(ctx, messageId, neighbor.id);
}

export function toggleShowAllQueuedFollowUps(
  ctx: Pick<AIChatOperationContext, "getState" | "setState">,
): void {
  ctx.setState({
    showAllQueuedFollowUps: !ctx.getState().showAllQueuedFollowUps,
  });
}

export function removeQueuedFollowUpMessage(
  ctx: AIChatFollowUpQueueContext,
  messageId: string,
): void {
  if (ctx.getState().editingQueuedFollowUpId === messageId) {
    cancelQueuedFollowUpEdit(ctx);
  }
  const queuedFollowUpMessages = ctx
    .getState()
    .queuedFollowUpMessages.filter(
      (queuedMessage) => queuedMessage.id !== messageId,
    );
  ctx.setState({
    queuedFollowUpMessages,
    ...(queuedFollowUpMessages.length === 0
      ? { showAllQueuedFollowUps: false }
      : {}),
  });
}

/**
 * Edits a queued follow-up in the composer, as T3 Code's
 * useQueuedRunEdit beginEdit (bb18f08c): the thread draft is kept aside,
 * the composer shows the queued message, and the queue row says it is
 * being edited. Editing another message discards the first edit.
 */
export function beginQueuedFollowUpEdit(
  ctx: AIChatFollowUpQueueContext,
  messageId: string,
): void {
  const queuedMessage = ctx
    .getState()
    .queuedFollowUpMessages.find((message) => message.id === messageId);
  const draftMessage = ctx.getState().messages.at(-1);
  if (
    !queuedMessage ||
    !draftMessage ||
    draftMessage.llmMessage != null ||
    ctx.getState().steeringQueuedFollowUpId != null
  ) {
    return;
  }
  const editor = getDraftEditor(ctx, draftMessage.id);
  if (ctx.getState().editingQueuedFollowUpId == null) {
    ctx.fields.queuedFollowUpEditStash =
      editor?.getEditorJSONState() ?? draftMessage.content ?? EMPTY_DOC;
  }
  setDraftContent(ctx, draftMessage.id, queuedMessage.content);
  ctx.setState({ editingQueuedFollowUpId: messageId });
  setEditMode(ctx, draftMessage.id.toString(), "edit");
  editor?.focusEndWithoutHostScroll(true);
}

/**
 * T3 Code's edit-latest shortcut (Alt+ArrowUp at the start of the
 * composer): edits the last queued message. False leaves the key to the
 * editor.
 */
export function editLatestQueuedFollowUp(
  ctx: AIChatFollowUpQueueContext,
): boolean {
  const latest = ctx.getState().queuedFollowUpMessages.at(-1);
  if (
    !latest ||
    ctx.getState().editingQueuedFollowUpId != null ||
    ctx.getState().steeringQueuedFollowUpId != null
  ) {
    return false;
  }
  ctx.setState({ showAllQueuedFollowUps: true });
  beginQueuedFollowUpEdit(ctx, latest.id);
  return true;
}

/** Ends the edit and puts the thread draft back into the composer. */
function endQueuedFollowUpEdit(ctx: AIChatFollowUpQueueContext): void {
  const draftMessage = ctx.getState().messages.at(-1);
  const stash = ctx.fields.queuedFollowUpEditStash ?? EMPTY_DOC;
  ctx.fields.queuedFollowUpEditStash = null;
  ctx.setState({ editingQueuedFollowUpId: null });
  if (draftMessage && draftMessage.llmMessage == null) {
    setDraftContent(ctx, draftMessage.id, stash);
    getDraftEditor(ctx, draftMessage.id)?.focusEndWithoutHostScroll(true);
  }
}

export function cancelQueuedFollowUpEdit(
  ctx: AIChatFollowUpQueueContext,
): void {
  if (ctx.getState().editingQueuedFollowUpId == null) return;
  endQueuedFollowUpEdit(ctx);
}

/**
 * "Update queued message": saves the composer's text into the queued
 * message. An empty composer saves nothing, as in T3 Code.
 */
export function saveQueuedFollowUpEdit(ctx: AIChatFollowUpQueueContext): void {
  const editingId = ctx.getState().editingQueuedFollowUpId;
  const draftMessage = ctx.getState().messages.at(-1);
  if (editingId == null || !draftMessage) return;
  const content = getDraftEditor(ctx, draftMessage.id)?.getEditorJSONState();
  const prompt = describeFollowUp(ctx, content);
  if (!content || !prompt) return;
  ctx.setState({
    queuedFollowUpMessages: ctx
      .getState()
      .queuedFollowUpMessages.map((message) =>
        message.id === editingId
          ? {
              ...message,
              content,
              prompt,
              preview: prompt.replace(/\s+/g, " "),
            }
          : message,
      ),
  });
  endQueuedFollowUpEdit(ctx);
}

/**
 * The queued message being edited left the queue (sent or steered). As in
 * T3 Code, the queued version goes; a changed edit stays in the composer
 * when the thread draft is empty, and is otherwise discarded with a
 * notice.
 */
function recoverQueuedFollowUpEdit(
  ctx: AIChatFollowUpQueueContext,
  left: QueuedFollowUpMessage,
): void {
  const draftMessage = ctx.getState().messages.at(-1);
  const editContent = draftMessage
    ? (getDraftEditor(ctx, draftMessage.id)?.getEditorJSONState() ??
      draftMessage.content)
    : undefined;
  const editText = describeFollowUp(ctx, editContent);
  const changed = editText !== left.prompt;
  const stashEmpty = !hasMeaningfulEditorContent(
    ctx.fields.queuedFollowUpEditStash,
  );
  if (changed && stashEmpty && editContent) {
    ctx.fields.queuedFollowUpEditStash = editContent;
  }
  endQueuedFollowUpEdit(ctx);
  if (changed && !stashEmpty) {
    emitErrorToContentScript({
      logger: ctx.deps.services.logger,
      events: ctx.getInputs().events,
      message:
        "The queued message is being sent. Your changes to it were lost. Type them again as a new message.",
      errorCategory: "red",
    });
  }
}

function steerIntoRun(
  ctx: AIChatFollowUpQueueContext,
  runId: string,
  { content, prompt }: QueuedFollowUpMessage,
): Effect.Effect<void, unknown> {
  const { aiChat, aiExecutions } = ctx.deps.bgModules;
  return Effect.gen(function* () {
    if (!editorNodeHasStructuredReferences(content)) {
      return yield* Effect.tryPromise({
        try: () => aiExecutions.steerExecution(runId, prompt),
        catch: (error) => error,
      });
    }
    const userId = getLiveGlobalState(ctx).user?.id;
    if (!userId) {
      return yield* Effect.fail(
        new Error("A message with references requires a signed-in user"),
      );
    }
    const prepared = yield* prepareAgentReferenceContext(ctx, {
      editorContentJson: content,
      includeCurrentPage: false,
    });
    const references = getReferencePreparationInput(
      ctx,
      prepared,
      generateUUID(),
    );
    yield* Effect.tryPromise({
      // Saving a reference can take minutes.
      try: () =>
        aiChat.startProviderRuntimeChat(
          { references, steer: { executionId: runId, userId, text: prompt } },
          { timeoutMs: 0 },
        ),
      catch: (error) => error,
    });
  }).pipe(Effect.uninterruptible);
}

/** The chat that held the message was left before the reply took it. */
export class DiscardedFollowUpError extends Error {}

/** Ends the mark of one message. Another chat can have its own by now. */
function clearSteeringMark(
  ctx: Pick<AIChatOperationContext, "getState" | "setState">,
  messageId: string,
): void {
  if (ctx.getState().steeringQueuedFollowUpId === messageId) {
    ctx.setState({ steeringQueuedFollowUpId: null });
  }
}

/** The steering has no page signal: it finishes also after the chat closes. */
export function steerQueuedFollowUpMessage(
  ctx: AIChatFollowUpQueueContext,
  messageId: string,
): Promise<void> {
  return runBoundaryEffect(
    Effect.gen(function* () {
      const message = ctx
        .getState()
        .queuedFollowUpMessages.find(
          (queuedMessage) => queuedMessage.id === messageId,
        );
      const runId = ctx.getState().run?.id;
      if (
        !message ||
        !runId ||
        !ctx.getState().isStreaming ||
        ctx.getState().steeringQueuedFollowUpId != null ||
        ctx.getState().editingQueuedFollowUpId === messageId
      ) {
        return;
      }

      if (ctx.fields.activeProviderExecutionId !== runId) {
        return yield* Effect.fail(
          new Error(
            "The active chat could not accept this message. It remains queued.",
          ),
        );
      }
      // Like T3 Code, the message stays queued, with its actions disabled,
      // until the running reply has taken it.
      ctx.setState({ steeringQueuedFollowUpId: messageId });
      const allowReload = holdPageReload(ctx);
      const isQueued = () =>
        ctx
          .getState()
          .queuedFollowUpMessages.some(({ id }) => id === messageId);
      // The chat stops its reads just before it drops the queue.
      let isDiscarded = false;
      ctx.fields.threadReads.addEventListener(
        "abort",
        () => {
          isDiscarded = isQueued();
        },
        { once: true },
      );
      yield* steerIntoRun(ctx, runId, message).pipe(
        Effect.catch((error) => {
          if (isQueued()) return Effect.fail(error);
          // The reply can end first. Its end then sends the message as the
          // next turn, so the message is not lost.
          return isDiscarded
            ? Effect.fail(
                new DiscardedFollowUpError("The chat was left", {
                  cause: error,
                }),
              )
            : Effect.void;
        }),
        Effect.ensuring(
          Effect.sync(() => {
            clearSteeringMark(ctx, messageId);
            allowReload();
          }),
        ),
      );

      removeQueuedFollowUpMessage(ctx, messageId);
    }),
  );
}

export function handleQueuedFollowUpSteeringError(
  ctx: Pick<AIChatOperationContext, "deps" | "getInputs">,
  error: unknown,
): void {
  ctx.deps.bgModules.errorHandling.events.emitDetached({
    type: "captureError",
    error,
    options: {
      context: "AI chat follow-up steering failed",
      errorClass: "red",
    },
  });
  emitErrorToContentScript({
    logger: ctx.deps.services.logger,
    events: ctx.getInputs().events,
    message:
      error instanceof DiscardedFollowUpError
        ? "Could not add your message to the reply in the previous chat. It was not sent."
        : "Could not add the message to the running reply. It will be sent after this reply.",
    errorCategory: "red",
  });
}

export function sendNextQueuedFollowUpMessage(
  ctx: Pick<
    AIChatOperationContext,
    | "aiChatSettings"
    | "continueReadOnlyThreadInNewThread"
    | "defaultChatModel"
    | "deps"
    | "events"
    | "fields"
    | "generateThreadId"
    | "getEditorCacheId"
    | "getInputs"
    | "getSignal"
    | "getState"
    | "getViewSource"
    | "handleSendMessageError"
    | "hasValidOpenRouterApiKey"
    | "insufficientCreditsDisplayMessage"
    | "loadOpenRouterFavoriteModelDetails"
    | "loadSelectedModelMetadata"
    | "openRouterApiKey"
    | "openRouterSelectedModelIds"
    | "resolveContentEntityByAnyId"
    | "selectedModelSelection"
    | "selectedThinkingLevel"
    | "sendNextQueuedFollowUpMessage"
    | "setState"
    | "waitForInitialization"
  >,
): Promise<void> {
  const nextMessage = ctx.getState().queuedFollowUpMessages[0];
  const draftMessage = ctx.getState().messages.at(-1);
  if (
    !nextMessage ||
    !draftMessage ||
    draftMessage.llmMessage != null ||
    ctx.getState().isStreaming
  ) {
    return Promise.resolve();
  }

  if (ctx.getState().editingQueuedFollowUpId === nextMessage.id) {
    recoverQueuedFollowUpEdit(ctx, nextMessage);
  }
  clearSteeringMark(ctx, nextMessage.id);
  const allowReload = holdPageReload(ctx);
  ctx.setState({
    queuedFollowUpMessages: ctx.getState().queuedFollowUpMessages.slice(1),
  });
  const { threadId } = ctx.getState();
  const putBack = Effect.sync(() => {
    // The queue on screen now belongs to another chat.
    if (ctx.getState().threadId !== threadId) return;
    ctx.setState({
      queuedFollowUpMessages: [
        nextMessage,
        ...ctx.getState().queuedFollowUpMessages,
      ],
    });
  });
  return runBoundaryEffect(
    sendMessageEffect(ctx, Number(draftMessage.id), {
      queuedContent: nextMessage.content,
      onAccepted: allowReload,
    }).pipe(
      Effect.tapCause(() => putBack),
      Effect.flatMap((isTaken) => (isTaken ? Effect.void : putBack)),
      Effect.ensuring(Effect.sync(allowReload)),
    ),
  );
}
