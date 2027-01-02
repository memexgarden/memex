import { Effect, Option } from "effect";
import type { AIChatStreamEvent } from "../logic/types";
import type {
  AiExecution,
  AiExecutionEvent,
  AiExecutionStatus,
} from "@app/common/features/ai-runtime/services/types";
import { toAgentRunEvent } from "@app/common/features/core/utils/agent-actions/agent-run-bridge";
import {
  consumeAsyncIterableEffect,
  readStreamTermination,
  viewerTaskEffect,
  type ActiveChatStreamSession,
} from "./chat-stream-lifecycle";
import { AUTHENTICATION_REQUIRED_ERROR_CODE } from "../utils/ai-chat-model-source";
import {
  REPLY_CONNECTION_LOST_ERROR_CODE,
  readStreamErrorCode,
} from "../utils/ai-chat-stream-failure";
import { getSteeredMessageText } from "../utils/steered-references";
import type { AIChatOperationContext } from "./ai-chat-operation-context";
import {
  addSteeredMessage,
  applyAgentStreamMessage,
} from "./ai-chat-agent-activity";
import {
  USER_STOPPED_RESPONSE_MESSAGE,
  clearActiveProviderExecutionIfMatches,
  closeProviderIteratorForSession,
  endStoppedStream,
  ensureSessionActiveOrThrowStop,
} from "./ai-chat-stream-sessions";

export type AIChatProviderRunContext = Pick<
  AIChatOperationContext,
  "deps" | "fields" | "getInputs" | "getSignal" | "getState" | "setState"
>;

export interface AIChatReplyCallbacks {
  onExecutionAccepted: (execution: AiExecution) => void;
  onEvent: (event: AIChatStreamEvent) => void;
}

export const responseStopped = Effect.suspend(() =>
  Effect.fail(new Error(USER_STOPPED_RESPONSE_MESSAGE)),
);

export function ensureSessionActive(
  ctx: Pick<AIChatOperationContext, "fields" | "getSignal" | "getState">,
  session: ActiveChatStreamSession,
): Effect.Effect<boolean, unknown> {
  return Effect.try({
    try: () => ensureSessionActiveOrThrowStop(ctx, session),
    catch: (error) => error,
  });
}

/** A connection that drops is opened again after each of these waits. */
const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];

const FAILED_STATUSES: ReadonlySet<AiExecutionStatus> = new Set([
  "failed",
  "cancelled",
  "interrupted",
]);

/** The run failed too, or can still finish without this view. */
function describeLostConnection(
  ctx: Pick<AIChatOperationContext, "deps">,
  session: ActiveChatStreamSession,
  executionId: string,
  error: unknown,
): Effect.Effect<unknown> {
  return viewerTaskEffect(
    session.viewSignal,
    Effect.tryPromise({
      try: () =>
        ctx.deps.bgModules.aiExecutions.getExecution(executionId, {
          signal: session.viewSignal,
        }),
      catch: (readError) => readError,
    }),
  ).pipe(
    Effect.map(
      (read) => Option.isSome(read) && FAILED_STATUSES.has(read.value.status),
    ),
    // The status is unknown while the network is down.
    Effect.orElseSucceed(() => false),
    Effect.map((hasFailed) =>
      hasFailed
        ? error
        : Object.assign(
            new Error(
              "The connection to this reply was lost, but the reply can still finish. Open this chat again to see it.",
              { cause: error },
            ),
            { errorCode: REPLY_CONNECTION_LOST_ERROR_CODE },
          ),
    ),
  );
}

/**
 * Gives the events of a run. The server ends the stream only after the last
 * event of the run, so an earlier end is a lost connection, and the stream
 * continues after the last event that arrived.
 */
function followExecution(
  ctx: Pick<AIChatOperationContext, "deps">,
  session: ActiveChatStreamSession,
  {
    executionId,
    onEvent,
    hasEnded,
  }: {
    executionId: string;
    onEvent: (event: AiExecutionEvent) => "stop" | void;
    hasEnded: () => boolean;
  },
): Effect.Effect<"completed" | "interrupted", unknown> {
  return Effect.gen(function* () {
    let after: number | undefined;
    let dropCount = 0;
    for (;;) {
      let hasStopped = false;
      let isHandlingEvent = false;
      const end = yield* consumeAsyncIterableEffect({
        iterable: ctx.deps.bgModules.aiExecutions.streamExecution(
          executionId,
          after === undefined ? {} : { after },
          { timeoutMs: 0, signal: session.viewSignal },
        ),
        signal: session.viewSignal,
        onIterator: (iterator) => {
          session.providerIterator = iterator;
        },
        onItem: (event) => {
          after = event.sequence;
          dropCount = 0;
          isHandlingEvent = true;
          const next = onEvent(event);
          isHandlingEvent = false;
          hasStopped = next === "stop";
          return next;
        },
      }).pipe(
        Effect.map((outcome) => ({ outcome, error: undefined })),
        Effect.catch((error) =>
          // The view refused the event, or the server refused the request.
          isHandlingEvent || typeof readStreamErrorCode(error) === "string"
            ? Effect.fail(error)
            : Effect.succeed({ outcome: undefined, error }),
        ),
      );
      if (end.outcome === "interrupted") return end.outcome;
      if (end.outcome && (hasStopped || hasEnded())) return end.outcome;

      closeProviderIteratorForSession(ctx, session);
      const delayMs = RECONNECT_DELAYS_MS[dropCount];
      if (delayMs === undefined) {
        return yield* Effect.flatMap(
          describeLostConnection(
            ctx,
            session,
            executionId,
            end.error ??
              new Error("Provider runtime stream ended before its last event."),
          ),
          Effect.fail,
        );
      }
      dropCount += 1;
      const wait = yield* viewerTaskEffect(
        session.viewSignal,
        Effect.sleep(delayMs),
      );
      if (Option.isNone(wait)) return "interrupted";
    }
  });
}

/**
 * Shows the reply of a run from its first event, so a view that connects
 * later shows the same as the view that sent the message.
 */
export function followProviderRun(
  ctx: AIChatProviderRunContext,
  session: ActiveChatStreamSession,
  {
    execution,
    completion,
    onEvent,
    onFirstToken,
  }: {
    execution: AiExecution;
    completion: Extract<AIChatStreamEvent, { type: "complete" }>;
    onEvent: (event: AIChatStreamEvent) => void;
    onFirstToken?: () => void;
  },
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    const emit = (event: AIChatStreamEvent) =>
      Effect.try({ try: () => onEvent(event), catch: (error) => error });
    let completed = false;
    let asksUser = false;
    let hasProviderError = false;
    let streamedText = "";
    const handleProviderEvent = (event: AiExecutionEvent): "stop" | void => {
      if (!ensureSessionActiveOrThrowStop(ctx, session)) {
        return "stop";
      }
      if (event.type === "error" && event.error.code === "cancelled") {
        // The user stopped the run, here or in another tab. The reply can end
        // before the answer to the Stop arrives.
        session.cancelledExecutionId = execution.id;
        endStoppedStream(ctx);
        return "stop";
      }
      const agentRunEvent = toAgentRunEvent(execution, event);
      if (agentRunEvent) {
        applyAgentStreamMessage(ctx, { event: agentRunEvent });
      }
      if (event.type === "user_message" && event.input.type === "text") {
        addSteeredMessage(ctx, String(completion.assistantMessageId), {
          id: event.id,
          text: getSteeredMessageText(event.input.text),
        });
        return;
      }
      if (event.type === "reasoning_delta" && event.text) {
        onEvent({ type: "reasoning", content: event.text });
        return;
      }
      if (event.type === "message_delta" && event.text) {
        if (!streamedText) onFirstToken?.();
        streamedText += event.text;
        ctx.setState({ connectionStatus: "streaming" });
        onEvent({ type: "content", content: event.text });
        return;
      }
      if (event.type === "message_reset") {
        if (streamedText) {
          streamedText = "";
          onEvent({ type: "reset" });
        }
        return;
      }
      if (event.type === "message_completed" && event.text) {
        completed = true;
        if (!streamedText) {
          onFirstToken?.();
          streamedText = event.text;
          onEvent({ type: "content", content: event.text });
        } else if (streamedText !== event.text) {
          streamedText = event.text;
          onEvent({ type: "reset" });
          onEvent({ type: "content", content: event.text });
        }
        clearActiveProviderExecutionIfMatches(ctx, execution.id);
        ctx.fields.lastAuthFailureProvider = null;
        ctx.setState({ connectionStatus: "idle" });
        onEvent(completion);
        return "stop";
      }
      if (event.type === "approval_requested") {
        ctx.fields.providerApprovalExecutionIds.set(
          event.approval.id,
          execution.id,
        );
        return;
      }
      if (event.type === "input_requested") {
        asksUser = true;
        onEvent({
          type: "content",
          content: event.request.question,
        });
        return;
      }
      if (event.type === "error") {
        hasProviderError = true;
        clearActiveProviderExecutionIfMatches(ctx, execution.id);
        if (event.error.code === AUTHENTICATION_REQUIRED_ERROR_CODE) {
          ctx.fields.lastAuthFailureProvider = execution.provider;
        }
        onEvent({
          error: event.error.message,
          ...(event.error.code ? { errorCode: event.error.code } : {}),
        });
        return;
      }
      if (event.type === "completed") {
        completed = true;
        clearActiveProviderExecutionIfMatches(ctx, execution.id);
        ctx.fields.lastAuthFailureProvider = null;
        onEvent(completion);
      }
    };
    const streamOutcome = yield* followExecution(ctx, session, {
      executionId: execution.id,
      onEvent: handleProviderEvent,
      hasEnded: () => completed || asksUser || hasProviderError,
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          closeProviderIteratorForSession(ctx, session);
          clearActiveProviderExecutionIfMatches(ctx, execution.id);
        }),
      ),
    );
    if (
      streamOutcome === "interrupted" ||
      !(yield* ensureSessionActive(ctx, session))
    ) {
      if (readStreamTermination(session) === "explicit-stop") {
        return yield* responseStopped;
      }
      return;
    }
    if (!completed && asksUser) {
      yield* emit(completion);
    }
  });
}
