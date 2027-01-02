import { Effect, Option } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { resolveContentEntityByAnyId } from "../utils/reference-counters";
import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import type { JSONContent } from "@tiptap/core";
import type { LegacyChatMessageEntity as ChatMessageEntity } from "@app/common/features/ai-chat/types";
import type { AIChatStreamRequest } from "../logic/types";
import {
  createInitialAgentChatState,
  getAgentChatState,
  type AgentChatState,
} from "../utils/agent-chat-state";
import {
  readStreamTermination,
  viewerTaskEffect,
} from "./chat-stream-lifecycle";
import {
  extractPlainTextFromEditorNode,
  initializeCopyMenuStates,
  initializeEditModes,
  initializeSearchStates,
  initializeTagPickerStates,
} from "./chat-message-helpers";
import {
  AUTHENTICATION_REQUIRED_ERROR_CODE,
  getSendModelErrorFor,
} from "../utils/ai-chat-model-source";
import { getIncludeWebResultsFor } from "../utils/ai-chat-model-picker";
import {
  prepareAgentReferenceContextEffect,
  type PrepareAgentReferenceContextParams,
  type PreparedAgentReferenceContext,
} from "./chat-unsaved-references";
import type { AIChatOperationContext } from "./ai-chat-operation-context";
import { syncAgentActivityClock } from "./ai-chat-agent-activity";
import { markChatPageOfSend } from "./ai-chat-composer-state";
import {
  readNextDraft,
  restoreMessagesWithLiveDraft,
} from "./ai-chat-draft-content";
import { setEditMode } from "./ai-chat-message-editing";
import {
  canSendMessageEffect,
  type SendGateOptions,
} from "./ai-chat-send-gate";
import {
  getCurrentPageContentId,
  getCurrentPageThreadHistoryContentId,
} from "./ai-chat-references";
import { runAgentChatEffect } from "./ai-chat-provider-runtime-chat";
import { performStreamWithSessionEffect } from "./ai-chat-stream-response";
import { holdPageReload } from "./ai-chat-unsaved-input";
import {
  createStreamSession,
  disposeSession,
  isActiveStreamSession,
} from "./ai-chat-stream-sessions";
import {
  getLiveGlobalState,
  isDebugAskAIEnabled,
  liveViewSource,
  selectedSpeed,
} from "./ai-chat-view-source";

export type AIChatSendMessageContext = Pick<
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
>;

type SendMessageOptions = SendGateOptions & {
  userActionId?: string;
  queuedContent?: JSONContent;
  /** Called when the server has the message. */
  onAccepted?: () => void;
};

export function sendMessage(
  ctx: AIChatSendMessageContext,
  messageId: number,
  options?: SendMessageOptions,
): Promise<void> {
  return runBoundaryEffect(
    Effect.asVoid(sendMessageEffect(ctx, messageId, options)),
  );
}

/**
 * The run has no page signal: a message that was sent stays sent. False when
 * the chat did not take the message, so its text is only with the caller.
 */
export function sendMessageEffect(
  ctx: AIChatSendMessageContext,
  messageId: number,
  options?: SendMessageOptions,
): Effect.Effect<boolean, unknown> {
  return Effect.suspend(() => {
    markChatPageOfSend(ctx, messageId);
    const allowReload = holdPageReload(ctx);
    const onAccepted = () => {
      allowReload();
      options?.onAccepted?.();
    };
    return executeSendMessage(ctx, messageId, { ...options, onAccepted }).pipe(
      Effect.ensuring(Effect.sync(allowReload)),
    );
  });
}

function executeSendMessage(
  ctx: AIChatSendMessageContext,
  messageId: number,
  options?: SendMessageOptions,
): Effect.Effect<boolean, unknown> {
  return Effect.gen(function* () {
    const signal = ctx.getSignal();
    const startId = ctx.getState().instantStart?.commandId;
    if (!(yield* canSendMessageEffect(ctx, messageId, options))) return false;
    // Another chat can take the place of the start during the wait.
    if (
      options?.startsChat &&
      ctx.getState().instantStart?.commandId !== startId
    ) {
      return false;
    }

    if (
      ctx.fields.readOnlyLoadedThreadId != null &&
      ctx.getState().threadId === ctx.fields.readOnlyLoadedThreadId
    ) {
      return yield* ctx.continueReadOnlyThreadInNewThread(messageId, options);
    }

    // Ask can run before the default model loads.
    const initRequestId = ++ctx.fields.latestStreamRequestId;
    const initialization = yield* viewerTaskEffect(
      signal,
      Effect.tryPromise({
        try: () => ctx.waitForInitialization(),
        catch: (error) => error,
      }),
    );
    if (
      signal.aborted ||
      Option.isNone(initialization) ||
      initRequestId !== ctx.fields.latestStreamRequestId
    ) {
      return false;
    }
    let { mode, messages } = ctx.getState();
    // The messages before the send. A start already shows its question as sent.
    let messagesBefore = messages;
    if (options?.startsChat) {
      messagesBefore = messages.slice(-1);
      messages = [{ id: messageId, content: messages[0].content }];
    }

    // Check if we're editing an existing message (going back in chat history)
    const targetIndex = messages.findIndex((msg) => msg.id === messageId);
    const targetMessage = messages[targetIndex];
    const isExistingMessage = targetMessage?.llmMessage != null;
    // A message the provider never accepted is not in the saved
    // conversation. Restart at the first later saved user message, or,
    // when there is none, send it as a new turn after the saved ones.
    const persistedRestartMessageId = isExistingMessage
      ? (targetMessage.persistedMessageId ??
        messages
          .slice(targetIndex + 1)
          .find(
            (message) =>
              message.llmMessage?.role === "user" &&
              message.persistedMessageId != null,
          )?.persistedMessageId)
      : undefined;
    const isProviderRestart = persistedRestartMessageId != null;
    const conversationRestart: AIChatStreamRequest["conversationRestart"] =
      isProviderRestart && persistedRestartMessageId
        ? {
            messageId: persistedRestartMessageId,
            expectedRevision: ctx.getState().providerConversationRevision,
          }
        : undefined;
    const restartFromConversationMessageIndex =
      isExistingMessage && !isProviderRestart
        ? messages
            .slice(0, targetIndex)
            .filter((message) => message.llmMessage != null).length
        : undefined;

    const isQueued = options?.queuedContent != null;
    // Read before a restart cuts the messages after the sent one.
    const newEditorMessage = readNextDraft(ctx, messageId, isQueued);
    if (
      conversationRestart != null ||
      restartFromConversationMessageIndex != null
    ) {
      messages = messages.slice(0, targetIndex + 1);
      messagesBefore = messages;
      if (!conversationRestart) {
        ctx.setState({
          messages,
          editModes: initializeEditModes(messages),
        });
      }
    }

    ctx.setState({
      loadState: "running",
      isStreaming: true,
      streamingStage: "gathering-context",
      referencePersistenceState: "pristine",
      referencePersistenceLastError: null,
      referencePersistenceStats: null,
    });

    const getEditor = ctx.deps.globalLogic.getEditor?.bind(
      ctx.deps.globalLogic,
    );
    const targetEditor = options?.queuedContent
      ? undefined
      : (getEditor?.(ctx.getEditorCacheId(messageId.toString())) ??
        ctx.deps.globalLogic.getActiveEditor());
    const activeEditor = targetEditor;
    if (isDebugAskAIEnabled(ctx)) {
      ctx.deps.services.logger.debug(
        "[AskAI][ai-chat-logic] sendMessage:resolvedEditor",
        {
          messageId,
          expectedEditorId: ctx.getEditorCacheId(messageId.toString()),
          hasExpectedEditor:
            getEditor?.(ctx.getEditorCacheId(messageId.toString())) != null,
          hasActiveEditor: ctx.deps.globalLogic.getActiveEditor() != null,
          hasSelectedEditor: activeEditor != null,
          selectedEditorIsEmpty: activeEditor?.isEmpty?.(),
        },
      );
    }
    if (
      !options?.queuedContent &&
      (!activeEditor || activeEditor.isEmpty?.())
    ) {
      ctx.setState({
        loadState: "pristine",
        isStreaming: false,
        streamingStage: null,
      });
      return yield* Effect.fail(
        new Error("Cannot send an empty AI chat message"),
      );
    }

    const currentMessageId = messageId;
    const streamingMessageId = currentMessageId + 1;
    const streamingMessage: ChatMessageEntity = {
      id: streamingMessageId,
      content: { type: "doc", content: [] },
    };
    if (!options?.startsChat) setEditMode(ctx, messageId.toString(), "edit");

    const editorJsonContent =
      options?.queuedContent ?? activeEditor?.getEditorJSONState();
    if (!editorJsonContent) {
      ctx.setState({
        loadState: "pristine",
        isStreaming: false,
        streamingStage: null,
      });
      return yield* Effect.fail(new Error("No JSON content in editor found"));
    }
    const previousThreadId = ctx.getState().threadId;
    const previousAgentChat = getAgentChatState(ctx.getState());
    const previousEditModes = ctx.getState().editModes;
    const previousIsSearchOpen = ctx.getState().isSearchOpen;
    const previousIsTagPickerOpen = ctx.getState().isTagPickerOpen;
    const previousIsCopyMenuOpen = ctx.getState().isCopyMenuOpen;
    const threadId = previousThreadId ?? ctx.generateThreadId();

    const currentMessages = [...messages];
    const indexToUpdate = currentMessages.findIndex((m) => m.id === messageId);
    const plainText = extractPlainTextFromEditorNode(editorJsonContent).trim();
    const optimisticMessageToSave: ChatMessageEntity = {
      id: messageId,
      persistedMessageId: targetMessage?.persistedMessageId,
      content: editorJsonContent,
      llmMessage: {
        role: "user",
        content: "User Request: " + plainText,
      },
    };

    if (indexToUpdate !== -1) {
      currentMessages[indexToUpdate] = optimisticMessageToSave;
    }

    // Sending ends the edit of this message only. A queued follow-up is sent
    // on its own, so the user can be editing another message.
    const editModesAfterSend = {
      ...ctx.getState().editModes,
      [messageId]: "view" as const,
    };
    // A model the client already knows is unusable answers with its error
    // at once, without a working run.
    const sendModelError = conversationRestart
      ? null
      : getSendModelErrorFor(liveViewSource(ctx));
    if (sendModelError) {
      if (sendModelError.errorCode !== AUTHENTICATION_REQUIRED_ERROR_CODE) {
        ctx.deps.bgModules.errorHandling.events.emitDetached({
          type: "captureError",
          error: sendModelError,
          options: {
            context: "AI chat send without a usable model",
            errorClass: "red",
          },
        });
      }
      const failedMessages: ChatMessageEntity[] = [
        ...currentMessages,
        {
          ...streamingMessage,
          llmMessage: { role: "assistant", content: "" },
          error: sendModelError.message,
          ...(sendModelError.errorCode
            ? { errorCode: sendModelError.errorCode }
            : {}),
        },
        newEditorMessage,
      ];
      ctx.setState({
        loadState: "pristine",
        isStreaming: false,
        streamingStage: null,
        instantStart: null,
        messages: failedMessages,
        editModes: initializeEditModes(failedMessages, editModesAfterSend),
        isSearchOpen: initializeSearchStates(failedMessages),
        isTagPickerOpen: initializeTagPickerStates(failedMessages),
        isCopyMenuOpen: initializeCopyMenuStates(failedMessages),
      });
      return true;
    }

    const nextMessages = [
      ...currentMessages,
      streamingMessage,
      newEditorMessage,
    ];
    const nextEditModes = initializeEditModes(nextMessages, editModesAfterSend);
    const agentChat: AgentChatState = {
      ...createInitialAgentChatState(),
      activityStartedAt: new Date().toISOString(),
      connectionStatus: "starting",
    };

    const session = createStreamSession(ctx, {
      threadId,
      isConversationRestart: conversationRestart != null,
    });
    syncAgentActivityClock(ctx, agentChat);
    ctx.setState({
      threadId,
      instantStart: null,
      messages: conversationRestart
        ? ctx
            .getState()
            .messages.map((message) =>
              message.id === messageId
                ? { ...message, content: editorJsonContent }
                : message,
            )
        : nextMessages,
      isStreaming: true,
      ...(!conversationRestart
        ? {
            editModes: nextEditModes,
            isSearchOpen: initializeSearchStates(nextMessages),
            isTagPickerOpen: initializeTagPickerStates(nextMessages),
            isCopyMenuOpen: initializeCopyMenuStates(nextMessages),
          }
        : {}),
      ...getAgentChatState(agentChat),
      agentActivityNowMs: Date.now(),
      isAgentActivityHistoryExpanded: false,
      expandedAgentActivitySectionIds: {},
    });
    ctx.getInputs().onAgentSessionChange?.(threadId);

    // Also in the wait above, the tab can open another page.
    const hasLeftPage =
      ctx.deps.globalLogic.agentChatEditor.isFromEarlierPage();
    let isTaken = true;
    const showPreparationFailure = (error: unknown) => {
      if (!isActiveStreamSession(ctx, session)) return;
      isTaken = false;
      disposeSession(ctx, session);
      syncAgentActivityClock(ctx, previousAgentChat);
      const restoredMessages = conversationRestart
        ? ctx.getState().messages
        : restoreMessagesWithLiveDraft(
            ctx,
            messagesBefore,
            options?.queuedContent ? undefined : editorJsonContent,
          );
      ctx.setState({
        threadId: previousThreadId,
        messages: restoredMessages,
        ...(!conversationRestart
          ? {
              editModes: initializeEditModes(
                restoredMessages,
                previousEditModes,
              ),
              isSearchOpen: previousIsSearchOpen,
              isTagPickerOpen: previousIsTagPickerOpen,
              isCopyMenuOpen: previousIsCopyMenuOpen,
            }
          : {}),
        ...previousAgentChat,
        isAgentActivityHistoryExpanded: false,
        expandedAgentActivitySectionIds: {},
      });
      ctx.getInputs().onAgentSessionChange?.(previousThreadId);
      ctx.handleSendMessageError(
        error,
        "AI chat initialization or reference preparation failed before agent start",
      );
    };
    const preparation = yield* viewerTaskEffect(
      session.viewSignal,
      Effect.suspend(() =>
        prepareAgentReferenceContext(ctx, {
          editorContentJson: editorJsonContent,
          includeCurrentPage: !hasLeftPage,
        }),
      ),
    ).pipe(
      // A step that throws must also put the message back.
      Effect.catchDefect(Effect.fail),
      Effect.catch((error) =>
        Effect.sync(() => {
          showPreparationFailure(error);
          return Option.none<PreparedAgentReferenceContext>();
        }),
      ),
    );
    if (Option.isNone(preparation) || !isActiveStreamSession(ctx, session)) {
      disposeSession(ctx, session);
      return isTaken;
    }
    const preparedReferenceContext = preparation.value;

    if (
      activeEditor &&
      preparedReferenceContext.editorContentJson !== editorJsonContent
    ) {
      activeEditor.setContent(preparedReferenceContext.editorContentJson);
    }
    const messageToSave: ChatMessageEntity = {
      id: messageId,
      persistedMessageId: targetMessage?.persistedMessageId,
      content: preparedReferenceContext.editorContentJson,
      llmMessage: {
        role: "user",
        content: "User Request: " + plainText,
      },
    };

    if (indexToUpdate !== -1) {
      currentMessages[indexToUpdate] = messageToSave;
    }

    ctx.setState({
      messages: ctx.getState().messages.map((message) =>
        message.id === messageId
          ? {
              ...message,
              content: preparedReferenceContext.editorContentJson,
            }
          : message,
      ),
    });

    const request: AIChatStreamRequest = {
      userActionId: options?.userActionId ?? generateUUID(),
      modelSelection: ctx.selectedModelSelection(),
      threadId,
      messageId,
      mode,
      thinkingLevel: ctx.selectedThinkingLevel(),
      speed: selectedSpeed(ctx),
      includeWebResults: getIncludeWebResultsFor(liveViewSource(ctx)),
      editorContentJson: preparedReferenceContext.editorContentJson,
      additionalSelectedContentIds:
        preparedReferenceContext.additionalSelectedContentIds,
      unsavedReferences: preparedReferenceContext.unsavedReferences,
      conversationRestart,
      restartFromConversationMessageIndex,
    };

    yield* performStreamWithSessionEffect(ctx, session, {
      request,
      runReply: (callbacks) =>
        runAgentChatEffect(ctx, session, request, {
          ...callbacks,
          onExecutionAccepted: (execution) => {
            callbacks.onExecutionAccepted(execution);
            options?.onAccepted?.();
          },
        }),
      readRestart: conversationRestart
        ? () => [
            ...currentMessages,
            streamingMessage,
            readNextDraft(ctx, messageId, isQueued),
          ]
        : undefined,
    }).pipe(
      Effect.catchDefect(Effect.fail),
      Effect.catch((error) =>
        Effect.sync(() => {
          if (
            readStreamTermination(session) !== null ||
            session.requestId !== ctx.fields.latestStreamRequestId ||
            ctx.getSignal().aborted ||
            session.ownerViewSignal !== ctx.getSignal()
          ) {
            return;
          }
          ctx.handleSendMessageError(
            error,
            "AI chat streaming execution failed",
          );
        }),
      ),
    );
    return true;
  });
}

export function prepareAgentReferenceContext(
  ctx: Pick<
    AIChatOperationContext,
    "deps" | "getSignal" | "resolveContentEntityByAnyId"
  >,
  params: Pick<
    PrepareAgentReferenceContextParams,
    "editorContentJson" | "includeCurrentPage"
  >,
): Effect.Effect<PreparedAgentReferenceContext, unknown> {
  return prepareAgentReferenceContextEffect({
    ...params,
    globalLogic: ctx.deps.globalLogic,
    liveGlobalState: getLiveGlobalState(ctx),
    services: ctx.deps.services,
    signal: ctx.getSignal(),
    resolveContentEntityByAnyId: (id) => ctx.resolveContentEntityByAnyId(id),
    getCurrentPageContentId: () => getCurrentPageThreadHistoryContentId(ctx),
  });
}
