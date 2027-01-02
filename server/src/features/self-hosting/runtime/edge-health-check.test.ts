import { afterEach, expect, it, vi } from "vitest";
import worker from "memex-edge-router/worker";
import { createHostedEdgeEnv } from "../../mcp-server/handlers/test-oauth-linking-harness";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  [200, []],
  // The gateway answers 403 when a request does not reach the database API.
  [403, ["rest"]],
  [503, ["rest"]],
])(
  "reads the database API through the gateway: status %i",
  async (status, unhealthyServices) => {
    const env = createHostedEdgeEnv();
    const probes: [string, string | null][] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (!String(url).startsWith(env.REST_ORIGIN)) return new Response("{}");
      probes.push([String(url), new Headers(init?.headers).get("x-memex-key")]);
      return new Response(null, { status });
    });
    const report = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    await worker.scheduled(null, env);

    expect(probes).toEqual([
      [
        `${env.REST_ORIGIN}/api/v1/rest/rpc/is_memex_handle_available?p_handle=health-check`,
        env.MEMEX_PUBLISHABLE_KEY,
      ],
    ]);
    const summary = report.mock.calls
      .map(([line]) => JSON.parse(String(line)))
      .find(
        ({ event }) => event === "edge_router.scheduled_health_check_unhealthy",
      );
    expect(summary?.unhealthyServices ?? []).toEqual(unhealthyServices);
  },
);

const ALERT_URL = "https://alerts.example.com/hook";

/** The database API is down, and `answer` is the service of the alerts. */
async function checkWithAlerts(
  answer: (request: RequestInit) => Promise<Response>,
) {
  const env = {
    ...createHostedEdgeEnv(),
    HEALTH_ALERT_WEBHOOK_URL: ALERT_URL,
  };
  const alerts: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (String(url) === ALERT_URL) {
      alerts.push(JSON.parse(String(init.body)));
      return answer(init);
    }
    const isDown = String(url).startsWith(env.REST_ORIGIN);
    return new Response("{}", { status: isDown ? 503 : 200 });
  });
  const report = vi.spyOn(console, "error").mockImplementation(() => undefined);

  await worker.scheduled(null, env);

  const webhookReports = report.mock.calls
    .map(([line]) => JSON.parse(String(line)))
    .filter(({ event }) => event.includes("health_alert_webhook"));
  return { alerts, webhookReports };
}

it.each([
  [
    "a refused alert",
    async () => new Response("no", { status: 500 }),
    [{ event: "edge_router.health_alert_webhook_http_error", status: 500 }],
  ],
  ["no problem for a delivered alert", async () => new Response("ok"), []],
])("sends one alert and reports %s", async (_name, answer, expected) => {
  const { alerts, webhookReports } = await checkWithAlerts(answer);

  expect(alerts).toEqual([
    expect.objectContaining({
      ok: false,
      failingServices: [
        expect.objectContaining({ service: "rest", status: 503 }),
      ],
    }),
  ]);
  expect(webhookReports).toEqual(
    expected.map((entry) => expect.objectContaining(entry)),
  );
});

it("ends the request of an alert that takes too long", async () => {
  const limits: AbortController[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
    const limit = new AbortController();
    limits.push(limit);
    return limit.signal;
  });
  let endedWith: unknown;

  const { alerts, webhookReports } = await checkWithAlerts(
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          endedWith = signal.reason;
          reject(signal.reason);
        });
        // The alert starts last, so the last limit is its own.
        limits.at(-1)?.abort(new DOMException("Too slow", "TimeoutError"));
      }),
  );

  expect(alerts).toHaveLength(1);
  expect(endedWith).toMatchObject({ name: "TimeoutError" });
  expect(webhookReports).toEqual([
    expect.objectContaining({
      event: "edge_router.health_alert_webhook_failed",
      errorName: "TimeoutError",
      timedOut: true,
    }),
  ]);
});

it("reports a service that does not answer within the time limit", async () => {
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    return new Response("{}");
  });
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((limit) =>
    limit === 5_000
      ? AbortSignal.abort(new DOMException("Too slow", "TimeoutError"))
      : timeout(limit),
  );
  const report = vi.spyOn(console, "error").mockImplementation(() => undefined);

  await worker.scheduled(null, createHostedEdgeEnv());

  const failure = report.mock.calls
    .map(([line]) => JSON.parse(String(line)))
    .find(
      ({ event }) => event === "edge_router.core_services_health_unhealthy",
    );
  expect(failure?.services.rest).toMatchObject({
    ok: false,
    status: null,
    error: "Timed out after 5000ms",
  });
});
