import { Effect } from "effect";
import { expect, test, vi } from "vitest";
import { PostHogHttpService } from "./posthog-http-service";

const MARKER = "sekret";
const NOW = 1_000_000;

function setup() {
  const request = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({}),
  );
  const service = new PostHogHttpService({
    projectKey: "phc_test",
    apiHost: "https://us.i.posthog.com",
    fetch: request as unknown as typeof fetch,
    now: () => NOW,
    createId: () => "event-1",
    getContext: () => ({
      server: "self-hosted",
      surface: "extension",
      release: "1.2.3",
    }),
    runDetached: (work) => void Effect.runFork(work),
  });
  return { service, request };
}

test("sends a named event under the code of the account", () => {
  const { service, request } = setup();
  service.applyAccess({
    mode: "identified",
    analyticsId: "code",
    endsAt: NOW + 1,
    isRecorded: true,
  });
  service.capture({
    name: "extension_action",
    action: "save page",
    succeeded: false,
    duration_ms: 120,
    title: MARKER,
    url: `https://${MARKER}.example`,
  } as never);
  expect(request).toHaveBeenCalledOnce();
  const [url, init] = request.mock.calls[0];
  expect(url).toBe("https://us.i.posthog.com/i/v0/e/");
  expect(JSON.parse(String(init.body))).toEqual({
    api_key: "phc_test",
    timestamp: "1970-01-01T00:16:40.000Z",
    event: "extension_action",
    properties: {
      $geoip_disable: true,
      $insert_id: "event-1",
      token: "phc_test",
      distinct_id: "code",
      server: "self-hosted",
      surface: "extension",
      release: "1.2.3",
      action: "save page",
      succeeded: false,
      duration_ms: 120,
    },
  });
});

test("sends nothing before the account agreed, or after its first days", () => {
  const { service, request } = setup();
  const event = { name: "extension_installed" } as const;
  service.capture(event);
  service.applyAccess({ mode: "anonymous", endsAt: null });
  service.capture(event);
  service.applyAccess({ mode: "off" });
  service.capture(event);
  // Without a yes the web app is connected to the account, but not the extension.
  const account = { mode: "identified", analyticsId: "code" } as const;
  service.applyAccess({ ...account, endsAt: NOW + 1, isRecorded: false });
  service.capture(event);
  service.applyAccess({ ...account, endsAt: NOW, isRecorded: true });
  service.capture(event);
  expect(request).not.toHaveBeenCalled();
});

test("stops at 60 events a minute", () => {
  const { service, request } = setup();
  service.applyAccess({
    mode: "identified",
    analyticsId: "code",
    endsAt: NOW + 1,
    isRecorded: true,
  });
  for (let i = 0; i < 100; i++) service.capture({ name: "install_clicked" });
  expect(request).toHaveBeenCalledTimes(60);
});
