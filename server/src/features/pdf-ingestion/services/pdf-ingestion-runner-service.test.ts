import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { SaveInsufficientCreditsError } from "@app/common/features/entitlements/types";
import { RequestCancelledError } from "../../core/utils/boundary-effect";
import { PdfIngestionWorkerFaultError } from "../types";
import { PdfIngestionRunnerService } from "./pdf-ingestion-runner-service";

const input = { userId: "user-1", sourceUrl: "https://arxiv.org/pdf/1.pdf" };
const result = { contentEntityId: "paper", isNew: true, jobId: "job-1" };

async function setUp(answer: RequestListener, timeoutMs?: number) {
  const requests: Array<{ url?: string; authorization?: string }> = [];
  const server = createServer((request, response) => {
    const { url, headers } = request;
    requests.push({ url, authorization: headers.authorization });
    answer(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  const service = new PdfIngestionRunnerService({
    serviceUrl: `http://127.0.0.1:${port}/`,
    authToken: "worker-token",
    timeoutMs,
  });
  return { requests, service };
}

/** Answers with one status after the other. */
function answerWith(...answers: Array<[status: number, body: unknown]>) {
  let next = 0;
  return ((_request, response) => {
    const [status, body] = answers[next++]!;
    response.writeHead(status).end(JSON.stringify(body));
  }) satisfies RequestListener;
}

describe("PdfIngestionRunnerService", () => {
  it("repeats the request while the worker cannot read the upload", async () => {
    const { requests, service } = await setUp(
      answerWith([500, { error: "Object not found" }], [200, { result }]),
    );

    await expect(service.initializePdfSource(input)).resolves.toEqual(result);

    expect(requests).toEqual(
      Array.from({ length: 2 }, () => ({
        url: "/pdf/initialize",
        authorization: "Bearer worker-token",
      })),
    );
  });

  it("reports the source refusal without the worker response", async () => {
    const error = "PDF source fetch failed with status 403";
    const failure: [number, unknown] = [
      500,
      { ok: false, error, errorDetails: { message: error, hint: "private" } },
    ];
    const { requests, service } = await setUp(
      answerWith(failure, failure, failure),
    );

    const outcome = service.initializePdfSource(input);
    await expect(outcome).rejects.toBeInstanceOf(PdfIngestionWorkerFaultError);
    await expect(outcome).rejects.toMatchObject({
      message:
        "The site denied access to the PDF (HTTP 403). Download the PDF and upload it to Memex.",
    });
    expect(requests).toHaveLength(3);
  });

  it("gives up after three failures of the worker", async () => {
    const failure: [number, unknown] = [503, { error: "starting" }];
    const { requests, service } = await setUp(
      answerWith(failure, failure, failure),
    );

    await expect(service.initializePdfSource(input)).rejects.toThrow(
      /^Memex could not import the PDF \(HTTP 503\). Try again later\.$/,
    );
    expect(requests).toHaveLength(3);
  });

  it.each([
    [
      [400, { error: "bad" }],
      "Memex could not import the PDF (HTTP 400). Try again later.",
    ],
    [
      [400, { error: "PDF source fetch failed with status 404" }],
      "The site could not send the PDF (HTTP 404). Check the link or upload the PDF to Memex.",
    ],
    [[200, { ok: false, error: "No pages" }], "No pages"],
    [[200, {}], "PDF ingestion worker returned no result"],
  ] as Array<[[number, unknown], string]>)(
    "reports the answer %j at once",
    async (answer, message) => {
      const { requests, service } = await setUp(answerWith(answer));

      await expect(service.initializePdfSource(input)).rejects.toThrow(message);
      expect(requests).toHaveLength(1);
    },
  );

  it("keeps a proxy error private", async () => {
    const { service } = await setUp((_request, response) => {
      response.writeHead(403).end("<html>private proxy details</html>");
    });

    await expect(service.initializePdfSource(input)).rejects.toMatchObject({
      message: "Memex could not import the PDF (HTTP 403). Try again later.",
    });
  });

  it("reports missing credits", async () => {
    const { service } = await setUp(answerWith([402, {}]));

    await expect(service.initializePdfSource(input)).rejects.toBeInstanceOf(
      SaveInsufficientCreditsError,
    );
  });

  it("ends a request that the worker does not answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => void vi.useRealTimers());
    const arrived = Promise.withResolvers<void>();
    const { requests, service } = await setUp(() => arrived.resolve(), 100);

    const failure = expect(service.initializePdfSource(input)).rejects.toThrow(
      "PDF ingestion worker did not answer in time",
    );
    // The limit ends only after the request arrived, on a slow machine also.
    await arrived.promise;
    await vi.advanceTimersByTimeAsync(100);
    await failure;
    expect(requests).toHaveLength(1);
  });

  it("ends the request with the signal of its caller", async () => {
    const stop = new AbortController();
    let closed: Promise<unknown> | undefined;
    const { service } = await setUp((request) => {
      closed = new Promise((resolve) => request.socket.on("close", resolve));
      stop.abort();
    });

    await expect(
      service.initializePdfSource(input, { signal: stop.signal }),
    ).rejects.toBeInstanceOf(RequestCancelledError);
    await closed;
  });
});
