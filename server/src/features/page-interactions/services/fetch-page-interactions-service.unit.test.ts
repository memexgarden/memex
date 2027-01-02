import type { Effect } from "effect";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { backendLogger } from "../../core/live/backend-logger";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { OutboundRequestBlockedError } from "../../core/utils/outbound-request-safety";
import { FetchPageInteractionsService } from "./fetch-page-interactions-service";

it("reports an outbound header timeout as a PDF gateway timeout", async () => {
  const service = new FetchPageInteractionsService({
    fetch,
    logger: backendLogger,
    firecrawl: { apiKey: "", baseUrl: "", maxConcurrency: 1 },
    fetchOutboundResponse: async () => {
      throw new DOMException("Deadline expired", "TimeoutError");
    },
  });
  await expect(
    runBoundaryEffect(
      service.fetchPdfSource({
        url: "https://example.com/document.pdf",
        rangeHeader: null,
        timeoutMs: 100,
        maxResponseBytes: 1024,
      }),
    ),
  ).rejects.toMatchObject({ status: 504 });
});

it("keeps the Firecrawl limit when a scrape starts as a place becomes free", async () => {
  let running = 0;
  let mostRunning = 0;
  const started: Array<() => void> = [];
  const service = new FetchPageInteractionsService({
    fetch: () => {
      running += 1;
      mostRunning = Math.max(mostRunning, running);
      return new Promise<Response>((resolve) => {
        started.push(() => {
          running -= 1;
          resolve(new Response(null, { status: 400 }));
        });
      });
    },
    logger: { ...backendLogger, warn: () => undefined },
    firecrawl: { apiKey: "key", baseUrl: "https://f.test", maxConcurrency: 1 },
    fetchOutboundResponse: async () => new Response(),
  });
  const scrapes: Promise<unknown>[] = [];
  const scrape = () => {
    scrapes.push(
      runBoundaryEffect(
        service.fetchFirecrawlWebContentEffect("https://example.com/"),
      ).catch((error: unknown) => error),
    );
  };

  scrape();
  scrape();
  await vi.waitFor(() => expect(started).toHaveLength(1));
  started[0]!();
  for (let step = 0; step < 30; step += 1) {
    await Promise.resolve();
    scrape();
  }
  for (let next = 1; next < scrapes.length; next += 1) {
    await vi.waitFor(() => expect(started.length).toBeGreaterThan(next), {
      interval: 1,
    });
    started[next]!();
  }
  await Promise.all(scrapes);

  expect(mostRunning).toBe(1);
});

/** Lets work that waits for no timer go on, such as the read of a body. */
async function settle() {
  for (let turn = 0; turn < 10; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Scrapes with one place. The answers go out in the order of the requests. */
function startScrapes(
  urls: string[],
  answers: Array<() => Response>,
  checkDestination: () => Response = () => new Response(),
) {
  const requested: string[] = [];
  const service = new FetchPageInteractionsService({
    fetch: async (_input, init) => {
      const { url } = JSON.parse(String(init?.body)) as { url: string };
      requested.push(url);
      return answers[requested.length - 1]!();
    },
    logger: backendLogger,
    firecrawl: { apiKey: "key", baseUrl: "https://f.test", maxConcurrency: 1 },
    fetchOutboundResponse: async () => checkDestination(),
  });
  const outcomes = urls.map((url) =>
    runBoundaryEffect(service.fetchFirecrawlWebContentEffect(url)).catch(
      (error: unknown) => error,
    ),
  );
  return { requested, outcomes };
}

describe("a Firecrawl scrape that fails", () => {
  // The bodies are the examples of Firecrawl's API reference and the messages
  // in apps/api/src/scraper/scrapeURL/error.ts of firecrawl/firecrawl.
  const answer = (status: number, body?: object, retryAfter?: string) => () =>
    new Response(body && JSON.stringify(body), {
      status,
      headers: retryAfter ? { "retry-after": retryAfter } : {},
    });
  const unknownError = answer(500, {
    success: false,
    code: "UNKNOWN_ERROR",
    error: "An unexpected error occurred on the server.",
  });
  const siteError = (code: string) =>
    answer(500, {
      success: false,
      code: "SCRAPE_SITE_ERROR",
      error: `The URL failed to load in the browser with error code "${code}".`,
    });
  const page = "https://example.com/private/page?user=1";
  let warn: MockInstance<typeof console.warn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    warn.mockRestore();
  });

  it("gives its place to another page during the wait for its retry", async () => {
    const other = "https://example.org/";
    const { requested, outcomes } = startScrapes(
      [page, other],
      [answer(429, undefined, "60"), answer(400), answer(400)],
    );

    await settle();
    expect(requested).toEqual([page, other]);
    expect(await outcomes[1]).toMatchObject({ status: 400 });
    vi.advanceTimersByTime(59_999);
    await settle();
    expect(requested).toHaveLength(2);
    vi.advanceTimersByTime(1);

    expect(await outcomes[0]).toMatchObject({ status: 400 });
    expect(requested).toEqual([page, other, page]);
  });

  it.each([
    ["asks for a long wait", "76", 429],
    ["does not end its answer", undefined, undefined],
  ])(
    "gives its place to another page when Firecrawl %s",
    async (_name, retryAfter, status) => {
      const { requested, outcomes } = startScrapes(
        [page, "https://example.org/"],
        [
          () =>
            new Response(new ReadableStream(), {
              status: 429,
              headers: retryAfter ? { "retry-after": retryAfter } : {},
            }),
          answer(400),
        ],
      );

      expect(await outcomes[1]).toMatchObject({ status: 400 });
      expect(requested).toHaveLength(2);
      vi.advanceTimersByTime(2_000);
      const first = await Promise.race([outcomes[0], settle()]);
      expect((first as { status?: number } | undefined)?.status).toBe(status);
    },
  );

  it.each([
    ["an unknown server error", unknownError, 500],
    [
      "a fault of its own proxy",
      siteError("ERR_TUNNEL_CONNECTION_FAILED"),
      500,
    ],
    ["a gateway error without JSON", answer(502), 502],
  ])("is tried twice after %s", async (_name, failure, status) => {
    const { requested, outcomes } = startScrapes(
      [page],
      [failure, failure, failure],
    );
    for (let second = 0; second < 60; second += 1) {
      await settle();
      vi.advanceTimersByTime(1_000);
    }

    expect(await outcomes[0]).toMatchObject({ status, source: "provider" });
    expect(requested).toHaveLength(2);
  });

  it.each([
    ...[400, 401, 402, 403, 404, 410, 451].map(
      (status) => [`status ${status}`, answer(status), status] as const,
    ),
    [
      "a page that refused Firecrawl",
      answer(200, {
        success: true,
        data: { rawHtml: "<html></html>", metadata: { statusCode: 403 } },
      }),
      403,
    ],
    ["a page that no engine can read", siteError("ERR_EMPTY_RESPONSE"), 500],
    ["a longer wait than the limit", answer(429, undefined, "76"), 429],
  ] as const)("is tried once after %s", async (_name, failure, status) => {
    const { requested, outcomes } = startScrapes([page], [failure, failure]);

    expect(await outcomes[0]).toMatchObject({ status });
    expect(requested).toHaveLength(1);
  });

  it("is not tried again when its destination becomes refused", async () => {
    let checks = 0;
    const { requested, outcomes } = startScrapes(
      [page],
      [unknownError, unknownError],
      () => {
        checks += 1;
        if (checks > 1) throw new OutboundRequestBlockedError();
        return new Response();
      },
    );
    await settle();
    vi.advanceTimersByTime(1_500);

    expect(await outcomes[0]).toMatchObject({
      message: expect.stringContaining("Blocked outbound destination"),
    });
    expect(requested).toHaveLength(1);
  });

  const failed = "[page-interactions] Firecrawl scrape failed";
  it.each([
    [
      "a fault that is tried again",
      siteError("ERR_TUNNEL_CONNECTION_FAILED"),
      [`${failed}, one retry follows`, failed],
      {
        status: 500,
        providerError: "SCRAPE_SITE_ERROR ERR_TUNNEL_CONNECTION_FAILED",
      },
    ],
    [
      "an error in an answer with status 200",
      answer(200, {
        success: false,
        code: "SCRAPE_DNS_RESOLUTION_ERROR",
        error: 'DNS resolution failed for hostname "example.com".',
      }),
      [failed],
      { providerError: "SCRAPE_DNS_RESOLUTION_ERROR" },
    ],
    [
      "a longer wait than the limit",
      answer(429, { success: false, code: "index_rate_limit" }, "76"),
      [failed],
      { status: 429, providerError: "index_rate_limit" },
    ],
    [
      "an answer that is not JSON",
      () => new Response("<p>private</p>"),
      [failed],
      { providerError: "SyntaxError" },
    ],
    [
      "an answer that has no object",
      () => new Response("null"),
      [failed],
      { providerError: "TypeError" },
    ],
  ])(
    "shows the domain and the error code in the log after %s",
    async (_name, failure, messages, fields) => {
      const { outcomes } = startScrapes([page], [failure, failure]);
      await settle();
      vi.advanceTimersByTime(1_500);
      await outcomes[0];

      expect(warn.mock.calls.map(([, message]) => message)).toEqual(messages);
      for (const [, , details] of warn.mock.calls) {
        expect(JSON.parse(String(details))).toEqual({
          pageDomain: "example.com",
          ...fields,
        });
      }
    },
  );

  it("is tried once when the error that blames the page arrives late", async () => {
    let sendBody = () => {};
    const { requested, outcomes } = startScrapes(
      [page],
      [
        () => {
          const { body } = siteError("ERR_EMPTY_RESPONSE")();
          const gate = new TransformStream();
          sendBody = () => void body!.pipeTo(gate.writable);
          return new Response(gate.readable, { status: 500 });
        },
        unknownError,
      ],
    );
    for (let second = 0; second < 10; second += 1) {
      await settle();
      vi.advanceTimersByTime(1_000);
    }
    sendBody();
    await outcomes[0];

    expect(requested).toHaveLength(1);
    expect(JSON.parse(String(warn.mock.calls[0]![2]))).toEqual({
      status: 500,
      pageDomain: "example.com",
      providerError: "SCRAPE_SITE_ERROR ERR_EMPTY_RESPONSE",
    });
  });

  it("does not take an error code from the address of a page", async () => {
    const { requested, outcomes } = startScrapes(
      [page],
      [
        answer(500, {
          success: false,
          code: "SCRAPE_SITE_ERROR",
          error: "Failed at https://example.com/ERR_TUNNEL_CONNECTION_FAILED",
        }),
      ],
    );
    await outcomes[0];

    expect(requested).toHaveLength(1);
    expect(JSON.parse(String(warn.mock.calls[0]![2]))).toEqual({
      status: 500,
      pageDomain: "example.com",
      providerError: "SCRAPE_SITE_ERROR",
    });
  });

  it("shows the address of a page without a domain name in the log", async () => {
    const { outcomes } = startScrapes(
      ["https://[2606:4700:4700::1111]/"],
      [siteError("ERR_EMPTY_RESPONSE")],
    );
    await outcomes[0];

    expect(JSON.parse(String(warn.mock.calls[0]![2]))).toEqual({
      status: 500,
      pageDomain: "[2606:4700:4700::1111]",
      providerError: "SCRAPE_SITE_ERROR ERR_EMPTY_RESPONSE",
    });
  });
});

it("sends no refused destination to Firecrawl", async () => {
  const scrape = vi.fn(async () => new Response());
  const service = new FetchPageInteractionsService({
    fetch: scrape,
    logger: { ...backendLogger, warn: () => undefined },
    firecrawl: { apiKey: "key", baseUrl: "https://f.test", maxConcurrency: 1 },
    fetchOutboundResponse: async () => {
      throw new OutboundRequestBlockedError();
    },
  });

  await expect(
    runBoundaryEffect(
      service.fetchFirecrawlWebContentEffect("https://example.com/"),
    ),
  ).rejects.toThrow("Blocked outbound destination");
  expect(scrape).not.toHaveBeenCalled();
});

type FetchOutbound = ConstructorParameters<
  typeof FetchPageInteractionsService
>[0]["fetchOutboundResponse"];

const createService = (fetchOutboundResponse: FetchOutbound) =>
  new FetchPageInteractionsService({
    fetch,
    logger: { ...backendLogger, warn: () => undefined },
    firecrawl: { apiKey: "", baseUrl: "", maxConcurrency: 1 },
    fetchOutboundResponse,
  });
const page = {
  url: "https://example.com/",
  headers: {},
  timeoutMs: 1_000,
};

it.each<
  [
    string,
    (service: FetchPageInteractionsService) => Effect.Effect<unknown, unknown>,
  ]
>([
  ["page download", (service) => service.fetchPublicUrlResponse(page)],
  ["redirect", (service) => service.fetchRedirectResponse(page.url)],
  ["feed request", (service) => service.fetchFeedCandidate(page.url, "GET")],
])("ends a %s when its caller stops", async (_name, request) => {
  const stop = new AbortController();
  const signals: AbortSignal[] = [];
  const service = createService((_url, { signal }) => {
    signals.push(signal!);
    return new Promise((_resolve, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason));
    });
  });

  const result = runBoundaryEffect(request(service), { signal: stop.signal });
  await vi.waitFor(() => expect(signals).toHaveLength(1));
  stop.abort();

  await expect(result).rejects.toThrow("Request cancelled");
  expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
});

it("does not download a page again when its caller stops during the wait", async () => {
  const stop = new AbortController();
  const download = vi.fn(async () => new Response(null, { status: 503 }));

  const result = runBoundaryEffect(
    createService(download).fetchPublicUrlResponse(page),
    { signal: stop.signal },
  );
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  stop.abort();

  await expect(result).rejects.toThrow("Request cancelled");
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(download).toHaveBeenCalledTimes(1);
});

it("downloads a page a second time after a retryable answer", async () => {
  const answers = [new Response(null, { status: 503 }), new Response("page")];
  const { response, bytes } = await runBoundaryEffect(
    createService(async () => answers.shift()!).fetchPublicUrlResponse(page),
  );

  expect(response.status).toBe(200);
  expect(new TextDecoder().decode(bytes)).toBe("page");
  expect(answers).toEqual([]);
});
