import { Effect } from "effect";
import type { MemexServicesCredential } from "@app/common/features/memex-services/types";
import { createOpenRouterChatModelConfig } from "~/features/core/utils/open-router-model-config";
import type { MemexServicesOpenRouter } from "../../memex-services/types";
import {
  type OpenRouterBillingContext,
  type OpenRouterChatOptions,
  type OpenRouterMessage,
  type OpenRouterSearchRewriteOptions,
  type SearchRewriteResult,
  DEFAULT_QUERY_REWRITE_MODEL,
  resolveQueryRewriteFallbackModel,
  resolveQueryRewriteModel,
  SEARCH_REWRITE_SEED,
} from "../types";
import {
  buildChatCompletionBody,
  buildReasoningConfig,
} from "./chat-completion-request";
import { postOpenRouter } from "./post-open-router";
import {
  createRequestAbortController,
  DEFAULT_OPEN_ROUTER_REQUEST_TIMEOUT_MS,
} from "./request-abort-controller";
import { assertOpenRouterResponseOk } from "./response-error";
import { shouldAttemptSearchRewriteFallback } from "./search-rewrite-fallback";
import { SEARCH_REWRITE_SYSTEM_PROMPT } from "./search-rewrite-prompt";
import { parseSearchRewriteResponse } from "./search-rewrite-response";
import { readSearchRewriteResponseContent } from "./stream-json-string-field";

const SEARCH_REWRITE_TIMEOUT_MS = 2_500;
const SEARCH_REWRITE_FALLBACK_TIMEOUT_MS = 1_500;

export interface RequestSearchRewriteParams {
  query: string;
  billingContext: OpenRouterBillingContext;
  memexServicesCredential?: MemexServicesCredential | null;
  options?: OpenRouterSearchRewriteOptions;
  apiKey: string;
  chatCompletionsUrl: string;
  requestTimeoutMs?: number;
  queryRewriteModel?: string;
  memexServices?: MemexServicesOpenRouter;
}

function streamRewriteCompletion(
  params: {
    apiKey: string;
    chatCompletionsUrl: string;
    requestTimeoutMs?: number;
    memexServices?: MemexServicesOpenRouter;
  },
  options: OpenRouterChatOptions,
  onEmbeddingQuery?: (embeddingQuery: string) => void,
): Effect.Effect<string, unknown> {
  const apiKey = options.apiKey || params.apiKey;
  const { messages, headers = {}, provider, signal, timeoutMs } = options;
  const effectiveTimeoutMs =
    timeoutMs ??
    params.requestTimeoutMs ??
    DEFAULT_OPEN_ROUTER_REQUEST_TIMEOUT_MS;

  return Effect.acquireUseRelease(
    Effect.sync(() => createRequestAbortController(signal, effectiveTimeoutMs)),
    (requestAbortController) =>
      Effect.gen(function* () {
        const modelId = options.model.primary;
        const response = yield* postOpenRouter({
          memexServices: params.memexServices,
          memexServicesCredential: options.memexServicesCredential,
          url: params.chatCompletionsUrl,
          path: "v1/chat/completions",
          apiKey,
          headers,
          body: buildChatCompletionBody({
            model: modelId,
            messages,
            provider,
            stream: true,
            reasoning: buildReasoningConfig(options, modelId),
            temperature: options.temperature,
            topP: options.topP,
            seed: options.seed,
            maxTokens: options.maxTokens,
            responseFormat: options.responseFormat,
          }),
          signal: requestAbortController.signal,
        });

        yield* Effect.tryPromise({
          try: () => assertOpenRouterResponseOk(response),
          catch: (error) => error,
        });

        return yield* readSearchRewriteResponseContent(
          response,
          onEmbeddingQuery,
        );
      }),
    (requestAbortController) =>
      Effect.sync(() => requestAbortController.cleanup()),
  );
}

export function requestSearchRewrite(
  params: RequestSearchRewriteParams,
): Effect.Effect<SearchRewriteResult, unknown> {
  const {
    query,
    billingContext,
    memexServicesCredential,
    options,
    queryRewriteModel,
  } = params;
  const primaryModel = resolveQueryRewriteModel(queryRewriteModel);
  const currentDateUTC = new Date().toISOString().slice(0, 10);
  const messages: OpenRouterMessage[] = [
    {
      role: "system",
      content: SEARCH_REWRITE_SYSTEM_PROMPT,
    },
    {
      role: "user",
      content: JSON.stringify({
        query,
        currentDateUTC,
      }),
    },
  ];

  const fallbackModel = resolveQueryRewriteFallbackModel(primaryModel);

  const askModel = (model: string, timeoutMs: number) =>
    Effect.gen(function* () {
      const content = yield* streamRewriteCompletion(
        params,
        {
          model: createOpenRouterChatModelConfig(model, { fallback: false }),
          // require_parameters stays false: not every endpoint of these
          // models advertises each parameter sent here, so requiring them
          // can answer 404.
          provider: {
            allow_fallbacks: true,
            require_parameters: false,
            sort: "latency",
            // Many hosts serve the default model. Use only those that do not
            // store or train on what people search for.
            ...(model === DEFAULT_QUERY_REWRITE_MODEL
              ? { data_collection: "deny" as const }
              : {}),
          },
          timeoutMs,
          signal: options?.signal,
          reasoning: false,
          disableFallback: true,
          temperature: 0,
          topP: 1,
          seed: SEARCH_REWRITE_SEED,
          maxTokens: 800,
          responseFormat: { type: "json_object" },
          messages,
          billingContext,
          memexServicesCredential,
        },
        options?.onEmbeddingQuery,
      );

      return yield* Effect.try({
        try: () =>
          parseSearchRewriteResponse(query, content, { currentDateUTC }),
        catch: (error) => error,
      });
    });

  const runFallback = (primaryError: unknown) =>
    askModel(fallbackModel, SEARCH_REWRITE_FALLBACK_TIMEOUT_MS).pipe(
      Effect.map((result) => ({
        ...result,
        fallback: { primaryModel, fallbackModel, primaryError },
      })),
      Effect.mapError((fallbackError) => {
        const primaryMessage =
          primaryError instanceof Error
            ? primaryError.message
            : String(primaryError);
        const fallbackMessage =
          fallbackError instanceof Error
            ? fallbackError.message
            : String(fallbackError);
        return new Error(
          `Primary search rewrite (${primaryModel}) failed (${primaryMessage}); fallback (${fallbackModel}) failed (${fallbackMessage})`,
          { cause: fallbackError },
        );
      }),
    );

  return askModel(primaryModel, SEARCH_REWRITE_TIMEOUT_MS).pipe(
    Effect.catch((primaryError) =>
      shouldAttemptSearchRewriteFallback(primaryError)
        ? runFallback(primaryError)
        : Effect.fail(primaryError),
    ),
  );
}
