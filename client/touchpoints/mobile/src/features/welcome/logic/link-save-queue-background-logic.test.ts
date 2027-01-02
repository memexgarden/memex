import { attempt } from "~/features/core/utils/with-request-limit";
import { Effect } from "effect";
import { setupDependencies } from "~/features/core/tests/test-dependencies";
import { WelcomeStorage } from "../storage/welcome-storage";
import { LinkSaveQueueBackgroundLogic } from "./link-save-queue-background-logic";

function setupQueue(sessionSeconds = 3600) {
  const app = setupDependencies();
  const storage = new WelcomeStorage(app.storage);
  const logic = new LinkSaveQueueBackgroundLogic({
    services: app.services,
    storage,
  });
  const claims = btoa(
    JSON.stringify({
      sub: "user-1",
      iss: "http://127.0.0.1:54321/api/v1/auth",
    }),
  );
  const session = {
    accessToken: `e30.${claims}.sig`,
    refreshToken: "refresh",
    expiresAt: Math.floor(Date.now() / 1000) + sessionSeconds,
    tokenType: "bearer",
    providerToken: null,
    providerRefreshToken: null,
  };
  logic.remoteInterface.configureAuth({
    getSession: () => session,
    acceptRefresh: () => false,
    rejectSession: () => undefined,
  });
  const { asyncStorage } = app.storage;
  const storedQueue = async () => {
    const raw = await asyncStorage.getItem("memex:mobile-link-save-queue:v2");
    return raw == null ? null : JSON.parse(raw);
  };
  return { logic, asyncStorage, storedQueue, services: app.services };
}

const first = { id: "first", url: "https://memex.garden/" };
const second = { id: "second", url: "https://github.com/memexgarden" };

it("persists another share while sending and reports a late failure after cleanup", async () => {
  const { logic, storedQueue, services } = setupQueue();
  const pending = Promise.withResolvers<never>();
  const save = vi
    .spyOn(services.welcomeCloud, "saveContentEntity")
    .mockReturnValueOnce(attempt(() => pending.promise))
    .mockReturnValue(Effect.succeed({ ok: true, processingRequestId: "sent" }));
  const capture = vi.spyOn(services.errorHandling, "captureError");
  await logic.initialize();
  await logic.enqueue(first);
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  await logic.enqueue(second);
  expect(await storedQueue()).toMatchObject([
    { ...first, status: "sending" },
    { ...second, status: "pending" },
  ]);
  await logic.cleanup();
  const offline = new Error("offline");
  pending.reject(offline);
  await vi.waitFor(async () =>
    expect(await storedQueue()).toMatchObject([
      { ...first, status: "failed", error: offline.message },
    ]),
  );
  expect(capture).toHaveBeenCalledWith(offline, {
    context: "mobile-link-save-queue:send",
    errorClass: "yellow",
  });
  await logic.retry(first.id);
  await vi.waitFor(async () => expect(await storedQueue()).toEqual([]));
});

it("serializes acceptance across a failed write and releases the next share", async () => {
  const { logic, asyncStorage, storedQueue, services } = setupQueue();
  const blocked = Promise.withResolvers<void>();
  const write = vi
    .spyOn(asyncStorage, "setItem")
    .mockReturnValueOnce(blocked.promise);
  const capture = vi.spyOn(services.errorHandling, "captureError");
  const accepted = logic.enqueue(first);
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  const next = logic.enqueue(second);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(write).toHaveBeenCalledTimes(1);
  logic.remoteInterface.configureAuth(null);
  const full = new Error("disk full");
  blocked.reject(full);
  await expect(accepted).rejects.toBe(full);
  await next;
  expect(capture).toHaveBeenCalledWith(full, {
    context: "mobile-link-save-queue:storage",
    errorClass: "red",
  });
  expect(await storedQueue()).toMatchObject([{ ...second, status: "pending" }]);
  expect(logic.getSnapshot().items).toEqual([]);
});

it("reports a session failure during a background drain", async () => {
  const { logic, asyncStorage, services } = setupQueue();
  const capture = vi.spyOn(services.errorHandling, "captureError");
  const failure = new Error("session unavailable");
  const read = asyncStorage.getItem.bind(asyncStorage);
  vi.spyOn(asyncStorage, "getItem").mockImplementationOnce(async (key) => {
    const value = await read(key);
    logic.remoteInterface.configureAuth({
      getSession: () => {
        throw failure;
      },
      acceptRefresh: () => false,
      rejectSession: () => undefined,
    });
    return value;
  });
  logic.resume();
  await vi.waitFor(
    () =>
      expect(capture).toHaveBeenCalledWith(failure, {
        context: "mobile-link-save-queue:drain",
        errorClass: "red",
      }),
    { timeout: 500 },
  );
});

it("keeps the link when the renewal of the sign-in never answers", async () => {
  vi.useFakeTimers();
  try {
    const { logic, storedQueue, services } = setupQueue(0);
    vi.spyOn(services.nativeOAuth, "refreshAuthSession").mockReturnValue(
      Effect.never,
    );
    await logic.enqueue(first);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await storedQueue()).toMatchObject([
      {
        ...first,
        status: "failed",
        error: expect.stringContaining("Sign-in verification timed out"),
      },
    ]);
  } finally {
    vi.useRealTimers();
  }
});
