import { attempt } from "../../core/utils/attempt";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { MissingTypeSafeKeyError } from "../../typesafe/types";
import { WebFetchFailedError, type FetchedPublicUrlContent } from "../types";
import { PageContentRetrievalLogic } from "./page-content-retrieval-logic";

export const URL = "https://example.com/recipes/bread";
export const LOGIN_URL = "https://example.com/login?next=/recipes/bread";

/** Paragraphs with different words, so that two copies share only equal paragraphs. */
export const paragraphs = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => {
    const words = Array.from(
      { length: 30 },
      (_word, word) => `word${from + index}x${word}`,
    );
    return `<p>${words.join(" ")}.</p>`;
  }).join("");
export const html = (body: string, head = "") =>
  `<!doctype html><html><head><title>Bread</title>${head}</head><body><article>${body}</article></body></html>`;
export const article = html(paragraphs(0, 10));
export const fetched = (
  overrides: Partial<FetchedPublicUrlContent> = {},
): FetchedPublicUrlContent => ({
  url: URL,
  bytes: new Uint8Array(),
  status: 200,
  contentType: "text/html",
  html: article,
  ...overrides,
});

export function createRetrieval(options: {
  origin?: FetchedPublicUrlContent | WebFetchFailedError;
  provider?: (FetchedPublicUrlContent | WebFetchFailedError)[];
  /** The answers of the page check, in order. The last one repeats. */
  decisions?: string[];
  copyDecision?: string;
  /** The server has no key for the page check. */
  hasNoPageCheckKey?: boolean;
  recordSummary?: () => Promise<void>;
}) {
  const decisions = [...(options.decisions ?? ["usable"])];
  const states: Record<string, unknown>[] = [];
  const providerCalls: unknown[] = [];
  const reports: { context: string; extras: object }[] = [];
  const summaries: object[] = [];
  const provider = [...(options.provider ?? [])];
  const answer = (value?: FetchedPublicUrlContent | WebFetchFailedError) => {
    if (!value || value instanceof Error) {
      throw value ?? new Error("unexpected fetch");
    }
    return value;
  };
  const logic = new PageContentRetrievalLogic({
    service: {
      fetchFirecrawlWebContentEffect: (_url: string, input?: object) =>
        attempt(async () => {
          providerCalls.push(input ?? null);
          return answer(provider.shift());
        }),
    } as never,
    logger: {} as never,
    fetchPublicUrlContent: () => attempt(async () => answer(options.origin)),
    evaluate: (async (input: { state: string; questions: object }) => {
      if (options.hasNoPageCheckKey) throw new MissingTypeSafeKeyError();
      states.push(JSON.parse(input.state));
      const isComparison = "comparison" in input.questions;
      const choice = isComparison
        ? options.copyDecision
        : decisions.length > 1
          ? decisions.shift()
          : decisions[0];
      return {
        answers: {
          [isComparison ? "comparison" : "content"]: { type: "choice", choice },
        },
      };
    }) as never,
    backendSentry: {
      captureException: (_error: unknown, report: never) =>
        reports.push(report),
    } as never,
    recordRetrievalSummary: async (_id, summary) => {
      await options.recordSummary?.();
      summaries.push({ ...summary });
    },
  });
  const retrieve = (
    params: Partial<Parameters<typeof logic.retrieve>[0]> = {},
  ) =>
    runBoundaryEffect(
      logic.retrieve({
        url: URL,
        userId: "user",
        processingRequestId: "request",
        billingContext: {} as never,
        ...params,
      }),
    );
  return { retrieve, states, providerCalls, reports, summaries };
}
