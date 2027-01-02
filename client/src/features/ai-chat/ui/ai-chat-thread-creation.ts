import { Effect } from "effect";
import type { JSONContent } from "@tiptap/core";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { LegacyChatMessageEntity as ChatMessageEntity } from "@app/common/features/ai-chat/types";
import {
  getContentEntityIdentityIds,
  resolveContentEntityByAnyId,
} from "@/features/core/utils/content-entity-cache";
import {
  createInitialAgentChatState,
  getAgentChatState,
} from "../utils/agent-chat-state";
import {
  createInstantStartState,
  createMessagesState,
} from "../utils/instant-start-state";
import { EMPTY_DOC } from "./chat-content-helpers";
import {
  editorNodeHasStructuredReferences,
  extractPlainTextFromEditorNode,
  hasMeaningfulEditorContent,
} from "./chat-message-helpers";
import type { AIChatViewSourceSnapshot } from "./ai-chat-logic-types";
import type { AIChatOperationContext } from "./ai-chat-operation-context";
import { loadModelsForCurrentRuntimeEffect } from "./ai-chat-provider-models";
import { startThreadReads } from "./ai-chat-read-scope";
import { getCurrentPageContentId } from "./ai-chat-references";
import { detachActiveStream } from "./ai-chat-stream-sessions";
import { showThreadHistory } from "./ai-chat-thread-history-sidebar";
import {
  getLiveGlobalState,
  isDebugAskAIEnabled,
  liveViewSource,
  selectedModelSource,
} from "./ai-chat-view-source";

export type AIChatThreadCreationContext = Pick<
  AIChatOperationContext,
  "deps" | "getState" | "getViewSource"
>;

export function createNewThreadWithConfirmation(
  ctx: Pick<
    AIChatOperationContext,
    | "aiChatSettings"
    | "defaultChatModel"
    | "deps"
    | "events"
    | "fields"
    | "getEditorCacheId"
    | "getInputs"
    | "getSignal"
    | "getState"
    | "getViewSource"
    | "hasValidOpenRouterApiKey"
    | "loadOpenRouterFavoriteModelDetails"
    | "loadSelectedModelMetadata"
    | "openRouterApiKey"
    | "openRouterSelectedModelIds"
    | "plugins"
    | "setState"
  >,
): Promise<void> {
  return runBoundaryEffect(
    Effect.gen(function* () {
      if (ctx.getInputs().readOnly || isNewThreadDisabled(ctx)) return;
      if (!(yield* confirmDiscardOfUnsentText(ctx, "Start a new chat"))) return;
      yield* createNewThreadEffect(ctx);
    }),
  );
}

type NewThreadContext = Pick<
  AIChatOperationContext,
  | "aiChatSettings"
  | "defaultChatModel"
  | "deps"
  | "events"
  | "fields"
  | "getEditorCacheId"
  | "getInputs"
  | "getSignal"
  | "getState"
  | "getViewSource"
  | "hasValidOpenRouterApiKey"
  | "loadOpenRouterFavoriteModelDetails"
  | "loadSelectedModelMetadata"
  | "openRouterApiKey"
  | "openRouterSelectedModelIds"
  | "setState"
>;

export function createNewThread(ctx: NewThreadContext): Promise<void> {
  return runBoundaryEffect(createNewThreadEffect(ctx));
}

export function createNewThreadEffect(
  ctx: NewThreadContext,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    if (ctx.getInputs().readOnly) return;
    yield* Effect.try({
      try: () => showNewThread(ctx),
      catch: (error) => error,
    });
    yield* loadModelsForCurrentRuntimeEffect(ctx, { cachedOnly: true });
  });
}

function showNewThread(ctx: NewThreadContext): void {
  if (isDebugAskAIEnabled(ctx)) {
    ctx.deps.services.logger.debug(
      "[AskAI][ai-chat-logic] createNewThread:start",
      {
        currentThreadId: ctx.getState().threadId,
        agentSessionId: ctx.getInputs().agentSessionId,
        draftEditorGeneration: ctx.getState().draftEditorGeneration,
        messages: ctx.getState().messages.map((message) => ({
          id: message.id,
          role: message.llmMessage?.role ?? "draft",
        })),
      },
    );
  }
  ctx.deps.globalLogic.agentChatEditor.markUsedOnPage();
  startThreadReads(ctx);
  detachActiveStream(ctx);
  ctx.fields.readOnlyLoadedThreadId = null;
  ctx.fields.messageEditSnapshots.clear();
  ctx.fields.lastAuthFailureProvider = null;

  const draftEditorId = ctx.getEditorCacheId("1");
  if (getLiveGlobalState(ctx).activeEditorId === draftEditorId) {
    ctx.deps.globalLogic.setActiveEditorId(null);
  }

  ctx.getInputs().onAgentSessionChange?.(undefined);
  if (isDebugAskAIEnabled(ctx)) {
    ctx.deps.services.logger.debug(
      "[AskAI][ai-chat-logic] createNewThread:setState",
      {
        draftEditorGenerationBefore: ctx.getState().draftEditorGeneration,
        draftEditorGenerationAfter: ctx.getState().draftEditorGeneration + 1,
      },
    );
  }

  const queuedStart = ctx.deps.globalLogic.agentChatEditor.getQueuedStart();
  // The question that the chat shows now goes with it.
  const isNewStart =
    queuedStart != null &&
    queuedStart.id !== ctx.getState().instantStart?.commandId;
  ctx.setState({
    loadState: "pristine",
    sendMessageError: null,
    threadLoadState: "pristine",
    threadLoadError: null,
    streamingStage: null,
    referencePersistenceState: "pristine",
    referencePersistenceLastError: null,
    referencePersistenceStats: null,
    threadId: undefined,
    threadTimelineKey: `new-thread:${ctx.getState().draftEditorGeneration + 1}`,
    loadingThreadId: undefined,
    draftEditorGeneration: ctx.getState().draftEditorGeneration + 1,
    referenceCounter: 1,
    isStreaming: false,
    ...(isNewStart
      ? createInstantStartState(queuedStart, getLiveGlobalState(ctx))
      : {
          instantStart: null,
          ...createMessagesState([{ id: 1, content: EMPTY_DOC }]),
        }),
    queuedFollowUpMessages: [],
    steeringQueuedFollowUpId: null,
    queuedFollowUpMenu: null,
    editingQueuedFollowUpId: null,
    showAllQueuedFollowUps: false,
    streamingMarkdown: null,
    streamingReasoning: null,
    reasoningByMessageId: {},
    steeredMessagesByMessageId: {},
    activeMessageId: null,
    inputContent: EMPTY_DOC,
    showThreadHistory: false,
    responseNotesByMessageId: {},
    existingReferenceIds: [],
    missingReferenceIds: [],
    referenceMap: {},
    targetMessageId: undefined,
    ...getAgentChatState(createInitialAgentChatState()),
    isAgentActivityHistoryExpanded: false,
    expandedAgentActivitySectionIds: {},
    approvalActionSelections: {},
    decidingApprovalIds: {},
    threadRuntime: undefined,
    isHistoryOnlyThread: false,
    providerConversationRevision: undefined,
    selectedModelSource: undefined,
    openRouterRuntimeModelId: undefined,
    providerRuntimeConnectionId: undefined,
    providerRuntimeModelId: undefined,
  });
}

type AIChatThreadDeletionContext = Pick<
  AIChatOperationContext,
  | "aiChatSettings"
  | "defaultChatModel"
  | "deps"
  | "events"
  | "executeTask"
  | "fields"
  | "getEditorCacheId"
  | "getInputs"
  | "getSignal"
  | "getState"
  | "getViewSource"
  | "hasValidOpenRouterApiKey"
  | "loadOpenRouterFavoriteModelDetails"
  | "loadSelectedModelMetadata"
  | "openRouterApiKey"
  | "openRouterSelectedModelIds"
  | "plugins"
  | "setState"
>;

export async function deleteThread(
  ctx: AIChatThreadDeletionContext,
  threadId: string,
): Promise<void> {
  if (
    ctx.getInputs().readOnly ||
    ctx.getState().deleteThreadState === "running"
  ) {
    return;
  }

  await ctx.executeTask("deleteThread", () =>
    deleteThreadEffect(ctx, threadId),
  );
}

// A confirmed deletion and its failure report also finish after the chat
// closes.
function deleteThreadEffect(
  ctx: AIChatThreadDeletionContext,
  threadId: string,
): Effect.Effect<void, unknown> {
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const confirmed = yield* Effect.tryPromise({
        try: () =>
          ctx.plugins.confirmation.request(
            "Do you really want to delete this chat?",
          ),
        catch: (error) => error,
      });
      if (!confirmed || ctx.getSignal().aborted) return;
      ctx.plugins.threadHistory.hideThreadDuringDeletion(threadId);
      ctx.setState({ deletingThreadId: threadId });

      yield* removeStoredThread(ctx, threadId).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => logFailedDeletion(ctx, error)),
        ),
        Effect.mapError(
          (error) =>
            new Error(
              error instanceof Error ? error.message : "Failed to delete chat",
            ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            ctx.plugins.threadHistory.hideThreadDuringDeletion(undefined);
            if (ctx.getState().deletingThreadId === threadId) {
              ctx.setState({ deletingThreadId: undefined });
            }
          }),
        ),
      );
    }),
  );
}

function removeStoredThread(
  ctx: AIChatThreadDeletionContext,
  threadId: string,
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const signal = ctx.getSignal();
    yield* Effect.tryPromise({
      try: () => ctx.deps.bgModules.aiChat.deleteThread(threadId),
      catch: (error) => error,
    });
    if (signal.aborted) return;
    ctx.plugins.threadHistory.removeThread(threadId);
    if (ctx.getState().threadId !== threadId) return;

    yield* createNewThreadEffect(ctx).pipe(
      Effect.catch((error) => {
        if (signal.aborted) return Effect.void;
        ctx.deps.bgModules.errorHandling.events.emitDetached({
          type: "captureError",
          error,
          options: {
            context: "Open a new chat after deletion",
            errorClass: "red",
          },
        });
        return Effect.fail(error);
      }),
    );
  });
}

function logFailedDeletion(
  ctx: Pick<AIChatOperationContext, "deps">,
  error: unknown,
): void {
  ctx.deps.services.logger.error("Failed to delete thread", { error });
}

function isBlankFreshDraftThread(
  ctx: AIChatThreadCreationContext,
  src: AIChatViewSourceSnapshot = liveViewSource(ctx),
): boolean {
  if (src.state.threadId != null) {
    return false;
  }

  if (src.state.messages.some((message) => message.llmMessage != null)) {
    return false;
  }

  if (src.state.messages.length !== 1) {
    return false;
  }

  return !hasNonEmptyDraftInput(ctx, src);
}

function hasNonEmptyDraftInput(
  ctx: AIChatThreadCreationContext,
  src: AIChatViewSourceSnapshot = liveViewSource(ctx),
): boolean {
  const draftMessage = getDraftInputMessage(ctx, src);
  if (!draftMessage) {
    return false;
  }

  return hasMeaningfulEditorContent(draftMessage.content);
}

export function getDraftInputMessage(
  ctx: AIChatThreadCreationContext,
  src: AIChatViewSourceSnapshot = liveViewSource(ctx),
): ChatMessageEntity | null {
  for (let index = src.state.messages.length - 1; index >= 0; index--) {
    const message = src.state.messages[index];
    if (!message.llmMessage) {
      return message;
    }
  }

  return null;
}

export function getDraftTransferState(
  ctx: Pick<
    AIChatOperationContext,
    "deps" | "getEditorCacheId" | "getState" | "getViewSource"
  >,
): {
  text: string;
  hasStructuredReferences: boolean;
} {
  const draftMessage = getDraftInputMessage(ctx);
  const editorContent =
    draftMessage != null
      ? ctx.deps.globalLogic
          .getEditor(ctx.getEditorCacheId(draftMessage.id.toString()))
          ?.getEditorJSONState()
      : null;
  const content = editorContent ?? draftMessage?.content;

  return {
    text: extractPlainTextFromEditorNode(content).trim(),
    hasStructuredReferences: editorNodeHasStructuredReferences(content),
  };
}

/** Ask AI adds a reference to the open page by itself on each open. */
function withoutOpenPage(
  node: JSONContent,
  openPageIds: ReadonlySet<string>,
): JSONContent {
  return {
    ...node,
    content: node.content
      ?.filter(
        ({ attrs }) =>
          !openPageIds.has(attrs?.contentId) ||
          attrs?.tagId ||
          attrs?.searchChunkContext,
      )
      .map((child) => withoutOpenPage(child, openPageIds)),
  };
}

/** Whether the draft holds text, or a reference that the user chose. */
export function hasDraftOfUser(
  ctx: AIChatThreadCreationContext,
  addedIds: Iterable<string> = [],
): boolean {
  const content = getDraftInputMessage(ctx)?.content;
  if (!content) return false;
  const openPageId = getCurrentPageContentId(ctx);
  const openPageIds = new Set([
    ...getContentEntityIdentityIds(
      resolveContentEntityByAnyId(ctx.deps.globalLogic.state, openPageId),
      openPageId,
    ),
    ...addedIds,
  ]);
  return hasMeaningfulEditorContent(withoutOpenPage(content, openPageIds));
}

export function hasUnsentInput(ctx: AIChatThreadCreationContext): boolean {
  return (
    hasDraftOfUser(ctx) || ctx.getState().queuedFollowUpMessages.length > 0
  );
}

/** Asks before an action that drops the draft or the queued messages. */
export function confirmDiscardOfUnsentText(
  ctx: AIChatThreadCreationContext & Pick<AIChatOperationContext, "plugins">,
  action: string,
  hasDraftToDiscard: (
    ctx: AIChatThreadCreationContext,
  ) => boolean = hasNonEmptyDraftInput,
): Effect.Effect<boolean, unknown> {
  return Effect.suspend(() => {
    const hasDraft = hasDraftToDiscard(ctx);
    const hasQueue = ctx.getState().queuedFollowUpMessages.length > 0;
    if (!hasDraft && !hasQueue) return Effect.succeed(true);
    const unsent = [
      ...(hasDraft ? ["the current draft"] : []),
      ...(hasQueue ? ["the queued messages"] : []),
    ].join(" and ");
    return Effect.tryPromise({
      try: () =>
        ctx.plugins.confirmation.request({
          title: hasDraft ? "Discard draft" : "Discard queued messages",
          description: `${action} and discard ${unsent}?`,
          confirmLabel: "Discard",
        }),
      catch: (error) => error,
    });
  });
}

/** Ask AI added the reference to an earlier page by itself: it is no draft. */
export const hasPageChatDraft = (ctx: AIChatThreadCreationContext): boolean =>
  hasDraftOfUser(ctx, ctx.deps.globalLogic.agentChatEditor.getEarlierPageIds());

/** Asks before a new chat about a page drops unsent text. */
export const confirmNewPageChat = (
  ctx: AIChatThreadCreationContext & Pick<AIChatOperationContext, "plugins">,
): Effect.Effect<boolean, unknown> =>
  confirmDiscardOfUnsentText(ctx, "Start a new chat", hasPageChatDraft);

export function isNewThreadDisabled(ctx: AIChatThreadCreationContext): boolean {
  return getIsNewThreadDisabledFor(ctx, liveViewSource(ctx));
}

export function getIsNewThreadDisabledFor(
  ctx: AIChatThreadCreationContext,
  src: AIChatViewSourceSnapshot,
): boolean {
  return isBlankFreshDraftThread(ctx, src);
}
