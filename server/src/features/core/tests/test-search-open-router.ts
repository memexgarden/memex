import type {
  OpenRouterDecisionOptions,
  OpenRouterDecisionResult,
} from "../../open-router/types";
import { EMBED_DIMENSIONS, EMBED_MODEL } from "../../search/utils/constants";
import { parseTypeSafeResponse } from "../../typesafe/services/evaluation/types";
import type { TypeSafeQuestions } from "../../typesafe/services/types";
import { TestOpenRouterService } from "./test-open-router-service";

// The offline provider handles text instructions and text choices only.
type TextQuestions = Record<
  string,
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: unknown[] }
  | { type: "noul"; instructions: string }
>;

function assertTextQuestions(
  questions: TypeSafeQuestions,
): asserts questions is TypeSafeQuestions & TextQuestions {
  for (const [id, question] of Object.entries(questions)) {
    if (
      typeof question.instructions !== "string" ||
      (question.type === "choice" &&
        Object.values(question.criteria).some(
          (value) => typeof value !== "string",
        ))
    ) {
      throw new Error(`The offline search provider needs text for ${id}.`);
    }
  }
}

/**
 * The answers of `testing/e2e/fake-openrouter`. The test file imports them and
 * passes them here: their `.ts` imports compile only with the test files.
 */
type FakeAnswers = {
  answerEmbeddings: (request: {
    model: string;
    input: string;
    dimensions: number;
  }) => { data: Array<{ embedding: number[] }> };
  answerDecisions: (request: {
    model: string;
    state: unknown;
    questions: TypeSafeQuestions & TextQuestions;
  }) => unknown;
};

/**
 * Offline OpenRouter for a search in the test process. Its query vectors match
 * the ones that the test stack stored for a page, so real Qdrant retrieval
 * finds the page. Decisions pass the real response parser. Set a rewrite with
 * `openRouter.setMockResponse("rewriteSearchQuery", ...)` and read the embedded
 * texts from `openRouter.embeddingInputs`.
 */
export function createTestSearchOpenRouter({
  answerEmbeddings,
  answerDecisions,
}: FakeAnswers) {
  const embed = (text: string) =>
    answerEmbeddings({
      model: EMBED_MODEL,
      input: text,
      dimensions: EMBED_DIMENSIONS,
    }).data[0]!.embedding;
  const openRouter = Object.assign(new TestOpenRouterService(), {
    evaluateDecisions: async <const Q extends TypeSafeQuestions>({
      model,
      state,
      questions,
    }: OpenRouterDecisionOptions<Q>): Promise<OpenRouterDecisionResult<Q>> => {
      assertTextQuestions(questions);
      return {
        evaluation: parseTypeSafeResponse<Q>(
          answerDecisions({ model, state, questions }),
          questions,
        ),
      };
    },
  });
  openRouter.setMockResponse("generateEmbedding", embed);
  return { openRouter, embed };
}
