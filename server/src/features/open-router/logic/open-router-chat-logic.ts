import { Effect, Schedule } from "effect";
import type { MemexServicesCredential } from "@app/common/features/memex-services/types";
import { Logic } from "@app/common/features/core/logic/logic";
import type { BackendLogicProps } from "../../core/logic/types";
import {
  type OpenRouterBillingContext,
  type OpenRouterChatBillingGateway,
  type OpenRouterChatOptions,
  type OpenRouterChatModelConfig,
  type OpenRouterMemexServicesCredentials,
  type OpenRouterUsageMetadata,
  type OpenRouterProxyChatOptions,
  type OpenRouterSearchRewriteOptions,
  type OpenRouterDecisionOptions,
  type OpenRouterDecisionResult,
  type ChatSearchNeedDecision,
  type SearchRewriteResult,
  OpenRouterDecisionTransportError,
} from "../types";
import type {
  OpenRouterModelSummary,
  OpenRouterModelCatalogEntry,
} from "@app/common/features/ai-chat/types";
import { createOpenRouterChatModelConfig } from "~/features/core/utils/open-router-model-config";
import type { TypeSafeQuestions } from "../../typesafe/services/types";
import {
  shouldRetryWithFallback,
  shouldRetryWithRequiredReasoning,
  type ChatRetryPolicy,
} from "../utils/chat-retry-policy";
import {
  isTransientTransportError,
  OPENROUTER_CHAT_TRANSPORT_MAX_ATTEMPTS,
} from "../utils/transport-retry";
import {
  BillingDispatchPlugin,
  type DispatchResult,
} from "./billing-dispatch-plugin";

type ChatDispatch<T> = (params: {
  modelId: string;
  apiKey?: string;
  forceRequiredReasoning: boolean;
}) => Effect.Effect<DispatchResult<T>, unknown>;

type OpenRouterChatLogicDeps = BackendLogicProps<never, "openRouterChat"> & {
  billingGateway?: OpenRouterChatBillingGateway;
  memexServicesCredentials?: OpenRouterMemexServicesCredentials;
};

export class OpenRouterChatLogic extends Logic<
  OpenRouterChatLogicDeps,
  Record<string, never>,
  never,
  { billingDispatch: BillingDispatchPlugin }
> {
  constructor(deps: OpenRouterChatLogicDeps) {
    super({
      deps,
      initialState: {},
      plugins: {
        billingDispatch: ({ billingGateway }) =>
          new BillingDispatchPlugin({ billingGateway }),
      },
    });
  }

  createBillingAwareModelConfig(
    autoModel: string,
    billingContext: OpenRouterBillingContext,
    options?: { fallback?: string | false },
  ): OpenRouterChatModelConfig {
    if (
      billingContext.billingScope === "user_action" &&
      billingContext.modelSelection.kind === "custom"
    ) {
      return createOpenRouterChatModelConfig(
        billingContext.modelSelection.modelId,
        { fallback: false },
      );
    }
    return createOpenRouterChatModelConfig(autoModel, options);
  }

  private dispatchWithBilling<T>(params: {
    options: { billingContext?: OpenRouterBillingContext };
    modelId: string;
    configuredApiKey?: string;
    dispatch: (apiKey?: string) => Effect.Effect<DispatchResult<T>, unknown>;
  }): Effect.Effect<T, unknown> {
    return Effect.gen({ self: this }, function* () {
      const isAvailable = yield* this.supportsChat();
      return yield* this.plugins.billingDispatch.executeDispatch({
        ...params,
        isAvailable,
      });
    });
  }

  private executeChat<T>(params: {
    options: OpenRouterChatOptions;
    configuredApiKey?: string;
    retryPolicy: ChatRetryPolicy;
    dispatch: ChatDispatch<T>;
  }): Effect.Effect<T, unknown> {
    const { options } = params;
    const models = options.disableFallback
      ? [options.model.primary]
      : [options.model.primary, options.model.fallback];

    const withTransportRetry = (
      modelId: string,
      forceRequiredReasoning: boolean,
    ) =>
      this.dispatchWithBilling({
        options,
        modelId,
        configuredApiKey: params.configuredApiKey,
        dispatch: (apiKey) =>
          params.dispatch({
            modelId,
            apiKey,
            forceRequiredReasoning,
          }),
      }).pipe(
        Effect.retry({
          while: params.retryPolicy.isTransientTransportError,
          times: params.retryPolicy.maximumTransportAttempts - 1,
          schedule: Schedule.exponential("1 seconds"),
        }),
      );

    const forModel = (modelId: string) =>
      withTransportRetry(modelId, false).pipe(
        Effect.catch((error) =>
          params.retryPolicy.shouldRetryWithRequiredReasoning({
            error,
            modelId,
          })
            ? withTransportRetry(modelId, true)
            : Effect.fail(error),
        ),
      );

    return models.length > 1
      ? forModel(models[0]).pipe(
          Effect.catch((error) =>
            shouldRetryWithFallback(error)
              ? forModel(models[1])
              : Effect.fail(error),
          ),
        )
      : forModel(models[0]);
  }

  hasApiKey(): boolean {
    return this.deps.services.openRouterChat.hasApiKey();
  }

  supportsChat(): Effect.Effect<boolean, unknown> {
    return Effect.gen({ self: this }, function* () {
      const serviceSupports =
        yield* this.deps.services.openRouterChat.supportsChat();
      if (serviceSupports) return true;
      if (!this.deps.memexServicesCredentials) return false;
      return (
        (yield* this.deps.memexServicesCredentials.readCredentialKind()) !==
        null
      );
    });
  }

  private readMemexServicesCredential(
    apiKey?: string,
  ): Effect.Effect<MemexServicesCredential | null | undefined, unknown> {
    if (apiKey || this.hasApiKey() || !this.deps.memexServicesCredentials) {
      return Effect.succeed(undefined);
    }
    return this.deps.memexServicesCredentials.readCredential();
  }

  chat(options: OpenRouterChatOptions): Effect.Effect<
    {
      content: string;
      usage?: OpenRouterUsageMetadata;
      reasoning?: boolean;
      providerGenerationId?: string;
      modelId?: string;
    },
    unknown
  > {
    return this.executeChat({
      options,
      configuredApiKey: options.apiKey,
      retryPolicy: {
        maximumTransportAttempts: OPENROUTER_CHAT_TRANSPORT_MAX_ATTEMPTS,
        isTransientTransportError,
        shouldRetryWithRequiredReasoning: ({ error, modelId }) =>
          shouldRetryWithRequiredReasoning({
            error,
            options,
            modelId,
          }),
      },
      dispatch: ({ modelId, apiKey, forceRequiredReasoning }) =>
        Effect.gen({ self: this }, function* () {
          const memexServicesCredential =
            yield* this.readMemexServicesCredential(apiKey);
          const result = yield* this.deps.services.openRouterChat.chat({
            ...options,
            apiKey,
            memexServicesCredential,
            model: {
              primary: modelId,
              fallback: modelId,
            },
            reasoning: forceRequiredReasoning ? true : options.reasoning,
          });
          return {
            value: result,
            providerGenerationId: result.providerGenerationId,
            usage: result.usage,
          };
        }),
    });
  }

  evaluateDecisions<const Q extends TypeSafeQuestions>(
    options: OpenRouterDecisionOptions<Q>,
  ): Effect.Effect<OpenRouterDecisionResult<Q>, unknown> {
    const service = this.deps.services.openRouterChat;
    if (!service.evaluateDecisions) {
      return Effect.fail(
        new OpenRouterDecisionTransportError(
          new Error("OpenRouter decisions are unavailable"),
        ),
      );
    }
    const evaluate = service.evaluateDecisions.bind(service);
    return this.dispatchWithBilling({
      options,
      modelId: options.model,
      configuredApiKey: options.apiKey,
      dispatch: (apiKey) =>
        Effect.gen({ self: this }, function* () {
          const memexServicesCredential =
            yield* this.readMemexServicesCredential(apiKey);
          const decision = yield* evaluate({
            ...options,
            apiKey,
            memexServicesCredential,
          }).pipe(
            Effect.mapError(
              (error) => new OpenRouterDecisionTransportError(error),
            ),
          );
          return {
            value: decision,
            usage: decision.usage,
            providerGenerationId: decision.providerGenerationId,
          };
        }),
    });
  }

  proxyChatCompletions(
    options: OpenRouterProxyChatOptions,
  ): Effect.Effect<Response, unknown> {
    const service = this.deps.services.openRouterChat;
    return service.proxyChatCompletions
      ? service.proxyChatCompletions(options)
      : Effect.fail(new Error("OpenRouter proxy chat is not available"));
  }

  listModels(options?: {
    apiKey?: string;
    signal?: AbortSignal;
  }): Promise<OpenRouterModelSummary[]> {
    return this.deps.services.openRouterChat.listModels(options);
  }

  listModelCatalogEntries(options?: {
    apiKey?: string;
    signal?: AbortSignal;
    sort?: "most-popular" | "top-weekly";
  }): Promise<OpenRouterModelCatalogEntry[]> {
    const service = this.deps.services.openRouterChat;
    return service.listModelCatalogEntries
      ? service.listModelCatalogEntries(options)
      : Promise.resolve([]);
  }

  private withCredential<T>(
    run: (
      credential: MemexServicesCredential | null | undefined,
    ) => Effect.Effect<T, unknown>,
  ): Effect.Effect<T, unknown> {
    return Effect.gen({ self: this }, function* () {
      const credential = yield* this.readMemexServicesCredential();
      return yield* run(credential);
    });
  }

  evaluateChatSearchNeed(
    input: {
      question: string;
      recentMessages: Array<{ role: string; content: string }>;
      existingReferenceCount: number;
    },
    billingContext: OpenRouterBillingContext,
  ): Effect.Effect<ChatSearchNeedDecision, unknown> {
    return this.withCredential((credential) =>
      this.deps.services.openRouterChat.evaluateChatSearchNeed(
        input,
        billingContext,
        credential,
      ),
    );
  }

  planChatSearchQueries(
    query: string,
    billingContext: OpenRouterBillingContext,
  ): Effect.Effect<string[], unknown> {
    return this.withCredential((credential) =>
      this.deps.services.openRouterChat.planChatSearchQueries(
        query,
        billingContext,
        credential,
      ),
    );
  }

  rewriteSearchQuery(
    query: string,
    billingContext: OpenRouterBillingContext,
    options?: OpenRouterSearchRewriteOptions,
  ): Effect.Effect<SearchRewriteResult, unknown> {
    return this.withCredential((credential) =>
      this.deps.services.openRouterChat.rewriteSearchQuery(
        query,
        billingContext,
        credential,
        options,
      ),
    );
  }

  translateQuery(
    query: string,
    billingContext: OpenRouterBillingContext,
  ): Effect.Effect<string, unknown> {
    return this.withCredential((credential) =>
      this.deps.services.openRouterChat.translateQuery(
        query,
        billingContext,
        credential,
      ),
    );
  }
}
