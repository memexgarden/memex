import { Effect } from "effect";
import { describe, expect, test } from "vitest";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { WebFetchFailedError } from "../types";
import { FetchPageInteractionsService } from "../services/fetch-page-interactions-service";
import { PageContentRetrievalLogic } from "./page-content-retrieval-logic";
import {
  URL,
  LOGIN_URL,
  paragraphs,
  html,
  article,
  fetched,
  createRetrieval,
} from "./test-page-content-retrieval";

describe("a page without a browser copy", () => {
  test("is the fetched page when the page check accepts it", async () => {
    const backend = createRetrieval({ origin: fetched() });

    await expect(backend.retrieve()).resolves.toEqual({
      kind: "public",
      content: fetched(),
    });

    expect(backend.summaries).toMatchObject([
      { winner: "origin", originOutcome: "passed", firecrawlAttempted: false },
    ]);
    expect(backend.states).toMatchObject([
      { requestedUrl: URL, httpStatus: 200, title: "Bread" },
    ]);
    expect(backend.reports).toEqual([]);
  });

  test("comes from the paid provider after a failure that it can fix", async () => {
    const backend = createRetrieval({
      origin: new WebFetchFailedError("Forbidden", 403, "origin"),
      provider: [fetched({ title: "Provider" })],
    });

    await expect(backend.retrieve()).resolves.toMatchObject({
      content: { title: "Provider" },
    });
    expect(backend.summaries).toMatchObject([
      {
        winner: "provider",
        originOutcome: "forbidden",
        originStatus: 403,
        firecrawlOutcome: "passed",
      },
    ]);
  });

  test("is not fetched from the provider when the page is gone", async () => {
    const failure = new WebFetchFailedError("Gone", 410, "origin", {
      providerFallbackEligible: false,
    });
    const backend = createRetrieval({ origin: failure });

    await expect(backend.retrieve()).rejects.toBe(failure);
    expect(backend.providerCalls).toEqual([]);
    expect(backend.reports).toMatchObject([
      {
        context: "page-content:retrieval-failed",
        extras: { domain: "example.com", status: 410, reasonCode: "gone" },
      },
    ]);
  });

  test("gives the provider more time when its copy still loads", async () => {
    const backend = createRetrieval({
      origin: new WebFetchFailedError("Forbidden", 403, "origin"),
      provider: [fetched(), fetched({ title: "Loaded" })],
      decisions: ["still_loading", "usable"],
    });

    await expect(backend.retrieve()).resolves.toMatchObject({
      content: { title: "Loaded" },
    });
    expect(backend.providerCalls).toEqual([
      null,
      { waitForMs: 2_000, maxAgeMs: 0 },
    ]);
  });

  test("keeps the reason of the first failure when the provider fails too", async () => {
    const backend = createRetrieval({
      origin: new WebFetchFailedError("Forbidden", 403, "origin"),
      provider: [new WebFetchFailedError("Provider down", 500, "provider")],
    });

    await expect(backend.retrieve()).rejects.toMatchObject({
      message: "Forbidden; Firecrawl fallback failed: Provider down",
      status: 500,
      source: "provider",
      reasonCode: "forbidden",
      providerFallbackEligible: false,
    });
    expect(backend.reports.map(({ context }) => context)).toEqual([
      "page-content:provider-fallback-failed",
      "page-content:retrieval-failed",
    ]);
  });

  test.each([
    ["a login page", fetched({ url: LOGIN_URL }), /./],
    ["an empty page", fetched({ html: html("") }), /no visible text/],
    [
      "a page without its declared text",
      fetched({
        html: html(
          paragraphs(20, 22),
          `<script type="application/ld+json">${JSON.stringify({
            "@type": "Article",
            articleBody: paragraphs(0, 10).replaceAll(/<\/?p>/g, " "),
          })}</script>`,
        ),
      }),
      /lacks the article body/,
    ],
    [
      "a file that is not a page",
      fetched({ html: undefined, contentType: "application/zip" }),
      /did not return HTML/,
    ],
  ])("rejects %s before the page check", async (_name, origin, message) => {
    const backend = createRetrieval({
      origin,
      provider: [new WebFetchFailedError("Provider down", 500, "provider")],
    });

    await expect(backend.retrieve()).rejects.toThrow(message);
    expect(backend.states).toEqual([]);
  });

  test("keeps a PDF and an image without a page check", async () => {
    const pdf = fetched({ html: undefined, contentType: "application/pdf" });
    const backend = createRetrieval({ origin: pdf });

    await expect(backend.retrieve()).resolves.toMatchObject({ content: pdf });
    expect(backend.states).toEqual([]);
  });

  test("saves the teaser of a paywalled page as a personal copy", async () => {
    const options = { origin: fetched(), decisions: ["paywalled"] };

    await expect(createRetrieval(options).retrieve()).resolves.toMatchObject({
      kind: "personal",
      winner: "origin_paywalled_personal",
      html: expect.stringContaining("word0x0"),
      evidence: { type: "public-fetch-failed", reasonCode: "paywalled" },
    });
    await expect(
      createRetrieval(options).retrieve({ userId: null }),
    ).rejects.toThrow("Authentication required for a personal page copy");
  });

  test("uses the stored personal copy when no copy can be fetched", async () => {
    const failure = new WebFetchFailedError("Gone", 410, "origin", {
      providerFallbackEligible: false,
    });
    const backend = createRetrieval({ origin: failure });

    await expect(
      backend.retrieve({
        loadStoredPersonalCopy: () =>
          Effect.succeed({ html: article, sourceId: "v1" }),
      }),
    ).resolves.toMatchObject({
      winner: "memex_v1_personal",
      memexV1SourceId: "v1",
      failure,
    });
    await expect(
      backend.retrieve({ loadStoredPersonalCopy: () => Effect.succeed(null) }),
    ).rejects.toBe(failure);
  });

  test("fails when the page check is not available", async () => {
    const backend = createRetrieval({
      origin: fetched(),
      decisions: ["not an answer"],
    });

    await expect(backend.retrieve()).rejects.toThrow(
      "Page content validation is unavailable",
    );
    expect(backend.reports).toMatchObject([
      {
        context: "page-content:jev-validation-failed",
        extras: { domain: "example.com" },
      },
    ]);
  });
});

describe("a page that may be saved without its content", () => {
  const failure = new WebFetchFailedError("Gone", 410, "origin", {
    providerFallbackEligible: false,
  });

  test("is saved with its metadata, and the failure is still reported", async () => {
    const backend = createRetrieval({ origin: failure });

    const result = await backend.retrieve({ allowMetadataOnly: true });

    expect(result).toEqual({
      kind: "personal",
      winner: "metadata_only",
      failure,
      evidence: {
        type: "public-fetch-failed",
        reason: "gone",
        reasonCode: "gone",
      },
    });
    expect(backend.reports).toMatchObject([
      { context: "page-content:retrieval-failed", extras: { status: 410 } },
    ]);
    expect(backend.summaries).toMatchObject([
      { winner: "metadata_only", originStatus: 410, fetchError: "Gone" },
    ]);
  });

  test("is saved when the stored copy is an access barrier", async () => {
    const backend = createRetrieval({
      origin: failure,
      decisions: ["blocked"],
    });

    await expect(
      backend.retrieve({
        allowMetadataOnly: true,
        loadStoredPersonalCopy: () =>
          Effect.succeed({ html: article, sourceId: "v1" }),
      }),
    ).resolves.toMatchObject({ winner: "metadata_only" });
  });

  test.each([
    ["nobody owns it", { userId: null }],
    ["its address is not of the web", { url: "file:///recipes/bread.html" }],
  ])("still fails when %s", async (_, params) => {
    const backend = createRetrieval({ origin: failure });

    await expect(
      backend.retrieve({ allowMetadataOnly: true, ...params }),
    ).rejects.toBe(failure);
  });

  test("still fails when the page check is not available", async () => {
    const backend = createRetrieval({
      origin: fetched(),
      decisions: ["not an answer"],
    });

    await expect(backend.retrieve({ allowMetadataOnly: true })).rejects.toThrow(
      "Page content validation is unavailable",
    );
  });

  test.each(["Not found", "<!doctype html>", "<!-- empty -->"])(
    "is saved when the site answers with %j, which has no root element",
    async (text) => {
      const backend = createRetrieval({
        origin: fetched({ html: text }),
        provider: [failure],
      });

      await expect(
        backend.retrieve({ allowMetadataOnly: true }),
      ).resolves.toMatchObject({
        winner: "metadata_only",
        failure: { message: expect.stringContaining("no visible text") },
      });
    },
  );
});

describe("a summary that cannot be stored", () => {
  const recordSummary = async () => {
    throw new Error("Database away");
  };

  test("does not fail the save of a good page", async () => {
    const backend = createRetrieval({ origin: fetched(), recordSummary });

    await expect(backend.retrieve()).resolves.toMatchObject({ kind: "public" });
    expect(backend.reports).toEqual([
      {
        context: "page-content:retrieval-summary-failed",
        extras: { processingRequestId: "request" },
      },
    ]);
  });

  test("does not hide why the page failed", async () => {
    const failure = new WebFetchFailedError("Gone", 410, "origin", {
      providerFallbackEligible: false,
    });
    const backend = createRetrieval({ origin: failure, recordSummary });

    await expect(backend.retrieve()).rejects.toBe(failure);
    expect(backend.reports.map(({ context }) => context)).toEqual([
      "page-content:retrieval-summary-failed",
      "page-content:retrieval-failed",
    ]);
  });
});

describe("a retrieval whose caller stops", () => {
  const forbidden = new WebFetchFailedError("Forbidden", 403, "origin");

  /** Stops a retrieval while `step` waits for its answer. */
  const stopDuring = async (
    step: "scrape" | "second scrape" | "page check",
  ) => {
    const stop = new AbortController();
    const summaries: object[] = [];
    let scrapes = 0;
    let checks = 0;
    const held = Promise.withResolvers<void>();
    const hold = (signal: AbortSignal) =>
      new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
        held.resolve();
      });
    const service = new FetchPageInteractionsService({
      fetch: async (_url, init) => {
        scrapes += 1;
        if (step === "scrape" || scrapes === 2) return hold(init!.signal!);
        return Response.json({
          success: true,
          data: { rawHtml: article, metadata: { statusCode: 200, url: URL } },
        });
      },
      logger: {} as never,
      firecrawl: {
        apiKey: "key",
        baseUrl: "https://f.test",
        maxConcurrency: 1,
      },
      fetchOutboundResponse: async () => new Response(),
    });
    const logic = new PageContentRetrievalLogic({
      service,
      logger: {} as never,
      fetchPublicUrlContent: () => Effect.fail(forbidden),
      evaluate: (async (input: { signal: AbortSignal }) => {
        checks += 1;
        if (step === "page check") return hold(input.signal);
        return {
          answers: { content: { type: "choice", choice: "still_loading" } },
        };
      }) as never,
      backendSentry: { captureException: () => undefined } as never,
      recordRetrievalSummary: async (_id, summary) => {
        summaries.push(summary);
      },
    });
    const result = runBoundaryEffect(
      logic.retrieve({
        url: URL,
        userId: "user",
        processingRequestId: "request",
        billingContext: {} as never,
      }),
      { signal: stop.signal },
    );
    await Promise.race([held.promise, result]);
    stop.abort();
    await expect(result).rejects.toThrow("Request cancelled");
    return { scrapes, checks, summaries };
  };

  test.each([
    ["scrape", { scrapes: 1, checks: 0 }],
    ["second scrape", { scrapes: 2, checks: 1 }],
    ["page check", { scrapes: 1, checks: 1 }],
  ] as const)("ends its %s and does no more", async (step, calls) => {
    await expect(stopDuring(step)).resolves.toEqual({
      ...calls,
      summaries: [],
    });
  });
});
