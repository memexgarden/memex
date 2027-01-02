import { Effect } from "effect";
import type { JSONContent } from "@tiptap/core";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { waitForAbort } from "@/features/core/utils/cache-read";
import { INSTANT_START_QUEUE_ID } from "@/features/core/ui/components/shared-composer/types";
import { isChatModelLoadingFor } from "../utils/ai-chat-model-picker";
import {
  INSTANT_START_MESSAGE_ID,
  createInstantStartState,
  createMessagesState,
  withPrompt,
} from "../utils/instant-start-state";
import { readDefaultPrompt } from "./ai-chat-default-prompt";
import { readDraftContent } from "./ai-chat-draft-content";
import { reportChatError } from "./ai-chat-error-report";
import {
  cancelQueuedFollowUpEdit,
  saveQueuedFollowUpEdit,
} from "./ai-chat-follow-up-queue";
import type { AIChatInitializationContext } from "./ai-chat-initialization";
import type { AIChatOperationContext } from "./ai-chat-operation-context";
import { trackAccount } from "./ai-chat-read-scope";
import { handleSendMessageError } from "./ai-chat-send-errors";
import { sendMessageEffect } from "./ai-chat-send-message";
import { createNewThreadEffect } from "./ai-chat-thread-creation";
import { getLiveGlobalState, liveViewSource } from "./ai-chat-view-source";
import {
  EMPTY_DOC,
  appendPromptTemplateToDraftContent,
} from "./chat-content-helpers";
import { hasMeaningfulEditorContent } from "./chat-message-helpers";

export type AIChatInstantStartContext = AIChatInitializationContext &
  Pick<AIChatOperationContext, "subscribe">;

/** Shows the queued question that starts a chat, unless the chat has it. */
export function showQueuedStart(ctx: AIChatInstantStartContext): void {
  const command = ctx.deps.globalLogic.agentChatEditor.getQueuedStart();
  const { instantStart, isStreaming, messages, threadId } = ctx.getState();
  if (!command || command.id === instantStart?.commandId) return;
  if (ctx.getInputs().readOnly) return;
  const isEmptyChat =
    !threadId &&
    !ctx.getInputs().agentSessionId &&
    !isStreaming &&
    messages.length === 1 &&
    messages[0].llmMessage == null;
  if (isEmptyChat) {
    ctx.setState(
      createInstantStartState(command, getLiveGlobalState(ctx), readDraft(ctx)),
    );
    return;
  }
  void runBoundaryEffect(
    createNewThreadEffect(ctx).pipe(
      Effect.catch((error) =>
        Effect.sync(() =>
          reportChatError(ctx, error, {
            context: "Start a new chat for an instant question",
            errorClass: "red",
          }),
        ),
      ),
    ),
  );
}

/**
 * Sends each question that starts the chat. The question leaves the queue when
 * the chat sent or dropped it, so a chat that closes earlier takes it again.
 */
export function watchInstantStarts(ctx: AIChatInstantStartContext): void {
  let commandId: number | undefined;
  const check = () => {
    const nextId = ctx.getState().instantStart?.commandId;
    if (nextId === commandId) return;
    if (commandId != null) {
      ctx.deps.globalLogic.acknowledgePendingEditorCommands(
        INSTANT_START_QUEUE_ID,
        [commandId],
      );
    }
    commandId = nextId;
    if (nextId != null) void runBoundaryEffect(runInstantStart(ctx, nextId));
  };
  ctx.registerCleanup(ctx.subscribe(check));
  check();
}

const getQuestion = (ctx: Pick<AIChatOperationContext, "getState">) =>
  ctx.getState().messages.find(({ id }) => id === INSTANT_START_MESSAGE_ID)
    ?.content;

function runInstantStart(
  ctx: AIChatInstantStartContext,
  commandId: number,
): Effect.Effect<void> {
  const signal = ctx.getSignal();
  const accountChanged = trackAccount(ctx);
  const { draftEditorGeneration } = ctx.getState();
  const isWaiting = () =>
    !signal.aborted && ctx.getState().instantStart?.commandId === commandId;
  const isSameChat = () =>
    !signal.aborted &&
    !accountChanged() &&
    ctx.getState().draftEditorGeneration === draftEditorGeneration;
  /** Without a send, the question goes to the composer. */
  const putBack = (question: JSONContent) => {
    if (isSameChat() && ctx.getState().threadId == null) {
      showDraftAlone(ctx, question);
    }
  };
  return Effect.gen(function* () {
    if (ctx.getState().instantStart?.needsDefaultPrompt) {
      const prompt = yield* readDefaultPrompt(ctx);
      if (!isWaiting()) return;
      addPrompt(ctx, commandId, prompt);
    }
    yield* waitForModel(ctx, isWaiting, signal);
    const question = getQuestion(ctx);
    if (!isWaiting() || !question) return;
    yield* sendMessageEffect(ctx, INSTANT_START_MESSAGE_ID, {
      queuedContent: question,
      startsChat: true,
      bypassAuthGate: true,
      bypassClientActionGate: true,
    }).pipe(
      Effect.catchDefect(Effect.fail),
      Effect.tap((isTaken) =>
        Effect.sync(() => {
          if (!isTaken) putBack(question);
        }),
      ),
      Effect.catch((error) =>
        Effect.sync(() => {
          const context = "AI chat instant start failed";
          const { isStreaming, threadId } = ctx.getState();
          // Another chat can show by now, and its messages did not fail.
          if (!isSameChat() || (threadId != null && !isStreaming)) {
            reportChatError(ctx, error, { context, errorClass: "red" });
            return;
          }
          putBack(question);
          handleSendMessageError(ctx, error, context);
        }),
      ),
    );
  });
}

const readDraft = (ctx: AIChatInstantStartContext): JSONContent => {
  const draft = ctx.getState().messages.at(-1);
  return draft ? readDraftContent(ctx, draft) : EMPTY_DOC;
};

/**
 * An empty chat again. The composer has what is not sent: the question, the
 * queued follow-ups and what the person typed.
 */
function showDraftAlone(
  ctx: AIChatInstantStartContext,
  question: JSONContent,
): void {
  // The composer can show a queued follow-up for a change. An empty composer
  // saves nothing, and then the edit ends without it.
  saveQueuedFollowUpEdit(ctx);
  cancelQueuedFollowUpEdit(ctx);
  const texts = [
    question,
    ...ctx.getState().queuedFollowUpMessages.map(({ content }) => content),
    readDraft(ctx),
  ].filter(hasMeaningfulEditorContent);
  ctx.setState({
    instantStart: null,
    queuedFollowUpMessages: [],
    ...createMessagesState([
      {
        id: 1,
        content: texts.reduce<JSONContent>(
          (content, text) => appendPromptTemplateToDraftContent(content, text),
          EMPTY_DOC,
        ),
      },
    ]),
  });
}

function addPrompt(
  ctx: AIChatInstantStartContext,
  commandId: number,
  prompt: string,
): void {
  ctx.setState({
    instantStart: { commandId, needsDefaultPrompt: false },
    messages: ctx
      .getState()
      .messages.map((message) =>
        message.id === INSTANT_START_MESSAGE_ID
          ? { ...message, content: withPrompt(message.content, prompt) }
          : message,
      ),
  });
}

/** Waits for the model, and for an AI provider while the chat asks for one. */
function waitForModel(
  ctx: AIChatInstantStartContext,
  isWaiting: () => boolean,
  signal: AbortSignal,
): Effect.Effect<void> {
  const isBlocked = () =>
    isWaiting() &&
    (isChatModelLoadingFor(liveViewSource(ctx)) ||
      (ctx.getInputs().requireProviderConnection === true &&
        ctx.getState().providerRuntimeConnectionState === "unconfigured"));
  const ready = Effect.callback<void>((resume) => {
    const check = () => {
      if (isBlocked()) return;
      unsubscribe();
      resume(Effect.void);
    };
    const unsubscribe = ctx.subscribe(check);
    check();
    return Effect.sync(unsubscribe);
  });
  return Effect.raceFirst(waitForAbort(signal), ready);
}
