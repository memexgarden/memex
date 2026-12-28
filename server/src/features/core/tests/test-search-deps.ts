import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { PageInteractionsStorage } from "@app/common/features/page-interactions/storage/page-interactions-storage";
import { UsersStorage } from "@app/common/features/users/storage/users-storage";
import { Effect } from "effect";
import { createAiBillingWorkflow } from "../../ai-billing/utils/billing-workflow";
import type { BackendSentryServiceInterface } from "../../error-handling/types";
import { FeatureFlagsLogic } from "../../feature-flags/logic/feature-flags-logic";
import type { OpenRouterServiceInterface } from "../../open-router/types";
import { JevSearchQueryClassificationLogic } from "../../search/logic/jev-search-query-classification-logic";
import { SearchStorage } from "../../search/storage/search-storage";
import { SearchViewKeywordsStorage } from "../../search/storage/search-view-keywords-storage";
import { createDirectSearchQueries } from "../../search/utils/pg-direct";
import { resolveSearchFilterViewKeywords } from "../../search/utils/qdrant-view-keywords";
import { JevEvaluationLogic } from "../../typesafe/logic/jev-evaluation-logic";
import type { TypeSafeServiceInterface } from "../../typesafe/services/types";
import type { FunctionHandlerDeps } from "../handlers/types";
import { EdgeRuntimeService } from "../services/edge-runtime-service";
import { runBoundaryEffect } from "../utils/boundary-effect";
import type { TestBackend } from "./api";
import { TestOpenRouterService } from "./test-open-router-service";
import {
  createTestQdrantStorage,
  createTestSearchCache,
} from "./test-search-storage";

/**
 * Test composition root for search preparation against an isolated backend.
 * Wires real storage and Jev classification with explicit stack config and no
 * live composition-root imports.
 */
export function createTestSearchPreparationDeps(params: {
  backend: Pick<TestBackend, "serviceClient" | "stack">;
  userId: string;
  openRouter?: OpenRouterServiceInterface;
  request?: Request;
}): FunctionHandlerDeps {
  const { backend, userId } = params;
  const { serviceClient: db, stack } = backend;
  const getServerTimestamp = Date.now;
  const logger = new MemoryLoggerService();
  const backendSentry: BackendSentryServiceInterface = {
    captureException: () => undefined,
    captureExceptionAndFlush: () => Effect.succeed(false),
  };
  const typeSafe: TypeSafeServiceInterface = {
    hasApiKey: () => false,
    evaluate: () =>
      Effect.fail(new Error("TypeSafe API key is not configured in tests")),
  };
  const openRouter = params.openRouter ?? new TestOpenRouterService();
  const services = {
    logger,
    backendSentry,
    edgeRuntime: new EdgeRuntimeService(),
    typeSafe,
    openRouter,
  };
  const searchViewKeywords = new SearchViewKeywordsStorage({ db });
  const searchQdrant = createTestQdrantStorage(stack);
  const storage = {
    pageInteractions: new PageInteractionsStorage({ storage: db }),
    search: new SearchStorage({
      db,
      directQueries: createDirectSearchQueries(
        (error, context) => backendSentry.captureException(error, { context }),
        () =>
          Effect.fail(
            new Error(
              "Direct Postgres search reads are disabled in search preparation tests",
            ),
          ),
      ),
    }),
    searchViewKeywords,
    searchQdrant,
    user: new UsersStorage({ storage: db, getServerTimestamp }),
  };
  const jevEvaluation = new JevEvaluationLogic(services);
  const jevClassifier = new JevSearchQueryClassificationLogic({
    storage: {},
    services,
    evaluateJev: (options, billingContext) =>
      runBoundaryEffect(jevEvaluation.evaluate(options, billingContext), {
        signal: options.signal,
      }),
  });
  const searchWorkflow = {
    cache: createTestSearchCache(),
    classifyJev: (
      input: Parameters<JevSearchQueryClassificationLogic["classify"]>[0],
    ) => jevClassifier.classify(input),
    resolveSearchFilterViewKeywords: ({
      signal,
      ...input
    }: {
      userId: string;
      filters: Parameters<typeof resolveSearchFilterViewKeywords>[0]["filters"];
      signal?: AbortSignal;
    }) =>
      runBoundaryEffect(
        resolveSearchFilterViewKeywords({
          ...input,
          viewStorage: searchViewKeywords,
          qdrant: searchQdrant,
        }),
        { signal },
      ),
  };

  return {
    db,
    storage,
    services,
    getServerTimestamp,
    aiBillingWorkflow: createAiBillingWorkflow({ expectedServiceToken: "" }),
    searchRuntimeWorkflow: {
      isFeatureEnabledForUser: (
        flagDeps: ConstructorParameters<typeof FeatureFlagsLogic>[0],
        targetUserId: string,
        flagId: Parameters<FeatureFlagsLogic["isFeatureEnabledForUser"]>[1],
      ) =>
        new FeatureFlagsLogic(flagDeps).isFeatureEnabledForUser(
          targetUserId,
          flagId,
        ),
    },
    searchWorkflow,
    userId,
    request: params.request ?? new Request(stack.apiUrl, { method: "POST" }),
    getApiUrl: () => stack.apiUrl,
  } as unknown as FunctionHandlerDeps;
}
