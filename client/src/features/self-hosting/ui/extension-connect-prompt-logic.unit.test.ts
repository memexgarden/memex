/** The connect prompt against the real background of the extension. */
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { createBrowserEvent } from "@/features/onboarding/logic/test-onboarding-background-logic";
import { ExtensionConnectPromptService } from "../services/extension-connect-prompt-service";
import {
  HOSTED_ID,
  LAB_ID,
  LAB_ORIGIN,
  NOW,
  TEAM_ID,
  TEAM_ORIGIN,
  configure,
  createBackendProfileRuntime,
  disposeBackendProfileRuntime,
  endExtensionLocks,
} from "../utils/extension/test-backend-profile-runtime";
import {
  EXTENSION_VERSION,
  sessionTokens,
} from "../utils/extension/test-extension-browser";
import { MEMEX_PENDING_PAIRING_STORAGE_KEY } from "../utils/profiles";
import { ExtensionConnectPromptLogic } from "./extension-connect-prompt-logic";

const EXPIRY_MS = 5 * 60_000;
const NOT_WAITING =
  "This request is no longer open. Go back to the sign-in page and connect again.";

let runtime: ReturnType<typeof createBackendProfileRuntime>;
let storage: ReturnType<typeof watchStorage>;

/** Tells of each write, as Chrome does, and can hold or fail the writes. */
function watchStorage() {
  const onChanged = createBrowserEvent();
  const area = chrome.storage.local as unknown as {
    set(items: Record<string, unknown>): Promise<void>;
  };
  const write = area.set.bind(area);
  const held = new Map<string, Promise<void>>();
  let failure: Error | undefined;
  area.set = async (items) => {
    await Promise.all(Object.keys(items).map((key) => held.get(key)));
    if (failure) throw failure;
    await write(items);
    void onChanged.emit(
      Object.fromEntries(Object.keys(items).map((key) => [key, {}])),
    );
  };
  return {
    onChanged,
    failWrites: (error: Error) => {
      failure = error;
    },
    holdWrites: (key: string) => {
      const gate = Promise.withResolvers<void>();
      held.set(key, gate.promise);
      return gate.resolve;
    },
  };
}

beforeEach(() => {
  runtime = createBackendProfileRuntime();
  storage = watchStorage();
  runtime.startBackground();
  runtime.addServer(TEAM_ORIGIN, TEAM_ID);
  runtime.addServer(LAB_ORIGIN, LAB_ID);
  runtime.http.exchangePairingCode.mockImplementation(() =>
    Effect.succeed(sessionTokens("account")),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await endExtensionLocks();
  disposeBackendProfileRuntime();
});

/** The sign-in page of a server asks, and waits for the answer. */
async function askToConnect(origin: string) {
  const answer = runtime.requestConnect(origin);
  const { requestId } = await runtime.waitForRequest(origin);
  return { answer, requestId };
}

async function openPrompt({ waits = true } = {}) {
  const captureError = vi.fn();
  const close = vi.fn();
  const logic = new ExtensionConnectPromptLogic({
    bgModules: { errorHandling: { events: { emitDetached: captureError } } },
    services: {
      logger: new MemoryLoggerService(),
      connectPrompt: new ExtensionConnectPromptService({
        webExtAPIs: {
          runtime: {
            sendMessage: (command) =>
              runtime.command(command as Record<string, unknown>),
          },
          storage,
        },
        window: { close },
      }),
    },
  } as never);
  onTestFinished(() => logic.cleanup());
  await logic.initialize();
  if (waits) {
    await vi.waitFor(() => expect(logic.state.loadState).toBe("success"));
  }
  const saves = logic.plugins.saves;
  return {
    logic,
    captureError,
    close,
    shownRequests: () =>
      logic
        .getShownRequests(logic.state, saves.state)
        .map(({ requestId }) => requestId),
    shownServers: () =>
      logic.getShownServers(logic.state, saves.state).map(({ id }) => id),
    activeServer: () => logic.state.store?.activeProfileId,
    runningAction: (key: string) =>
      logic.getRunningAction(logic.state, saves.state, key),
    errorOf: (key: string) => saves.state.errorsByKey[key],
    errorsOfGoneItems: () =>
      logic.getErrorsOfGoneItems(logic.state, saves.state),
  };
}

it("shows that it loads, and then the requests and the servers", async () => {
  const { requestId } = await askToConnect(TEAM_ORIGIN);
  const { logic, shownRequests, shownServers } = await openPrompt({
    waits: false,
  });
  expect(logic.state).toMatchObject({ loadState: "running", store: null });

  await vi.waitFor(() => expect(logic.state.loadState).toBe("success"));
  expect(shownRequests()).toEqual([requestId]);
  expect(shownServers()).toEqual([HOSTED_ID]);
});

it("shows a second request that arrives while it is open", async () => {
  const team = await askToConnect(TEAM_ORIGIN);
  const { logic, shownRequests } = await openPrompt();

  const lab = await askToConnect(LAB_ORIGIN);
  await vi.waitFor(() =>
    expect(shownRequests()).toEqual([team.requestId, lab.requestId]),
  );

  await logic.cleanup();
  expect(storage.onChanged.listeners.size).toBe(0);
});

it("closes after accepting the only request once its approval is stored", async () => {
  const { answer, requestId } = await askToConnect(TEAM_ORIGIN);
  const release = storage.holdWrites(MEMEX_PENDING_PAIRING_STORAGE_KEY);
  const prompt = await openPrompt();

  const accepting = prompt.logic.acceptRequest(requestId);
  expect(prompt.runningAction(requestId)).toBe("approve-connect");
  expect(prompt.shownRequests()).toEqual([requestId]);
  expect(prompt.close).not.toHaveBeenCalled();

  release();
  await accepting;

  expect(await answer).toMatchObject({ status: "approved" });
  expect(prompt.shownRequests()).toEqual([]);
  expect(prompt.runningAction(requestId)).toBeNull();
  expect(prompt.close).toHaveBeenCalledOnce();
  expect(prompt.captureError).not.toHaveBeenCalled();
});

it("adds an accepted server only after its page signed in while another request waits", async () => {
  const team = await askToConnect(TEAM_ORIGIN);
  const lab = await askToConnect(LAB_ORIGIN);
  const prompt = await openPrompt();

  const accepting = prompt.logic.acceptRequest(team.requestId);
  expect(prompt.runningAction(team.requestId)).toBe("approve-connect");
  expect(prompt.shownRequests()).toEqual([team.requestId, lab.requestId]);
  await accepting;

  expect(prompt.shownRequests()).toEqual([lab.requestId]);
  expect(prompt.runningAction(team.requestId)).toBeNull();
  expect(prompt.shownServers()).toEqual([HOSTED_ID]);
  expect(prompt.activeServer()).toBe(HOSTED_ID);
  expect(prompt.close).not.toHaveBeenCalled();

  const approval = (await team.answer) as { instanceId: string; nonce: string };
  expect(await runtime.pair({ origin: TEAM_ORIGIN, ...approval })).toEqual({
    status: "success",
  });

  await vi.waitFor(() => expect(prompt.activeServer()).toBe(TEAM_ID));
  expect(prompt.shownServers()).toEqual([HOSTED_ID, TEAM_ID]);
  expect(prompt.close).not.toHaveBeenCalled();

  await prompt.logic.acceptRequest(lab.requestId);
  expect(await lab.answer).toMatchObject({ status: "approved" });
  expect(prompt.close).toHaveBeenCalledOnce();
  expect(prompt.captureError).not.toHaveBeenCalled();
});

it("finishes an accepted connection when the window closes during the save", async () => {
  const { answer, requestId } = await askToConnect(TEAM_ORIGIN);
  const release = storage.holdWrites(MEMEX_PENDING_PAIRING_STORAGE_KEY);
  const prompt = await openPrompt();

  const accepting = prompt.logic.acceptRequest(requestId);
  await prompt.logic.cleanup();
  release();
  await accepting;

  expect(await answer).toMatchObject({ status: "approved" });
  expect(prompt.close).not.toHaveBeenCalled();
});

it("stays open when another item has an error after the last request is accepted", async () => {
  const team = await askToConnect(TEAM_ORIGIN);
  const lab = await askToConnect(LAB_ORIGIN);
  const prompt = await openPrompt();

  // Expire TEAM_ORIGIN before accepting it, while keeping LAB_ORIGIN open.
  vi.setSystemTime(NOW + EXPIRY_MS + 1);
  await prompt.logic.acceptRequest(team.requestId);
  expect(prompt.errorOf(team.requestId)).toBe(NOT_WAITING);

  // Move time back so LAB_ORIGIN can be accepted and cleared.
  vi.setSystemTime(NOW);
  await prompt.logic.acceptRequest(lab.requestId);
  expect(await lab.answer).toMatchObject({ status: "approved" });

  // Wait for expired TEAM_ORIGIN to leave the queue.
  await vi.advanceTimersByTimeAsync(EXPIRY_MS);
  await vi.waitFor(() =>
    expect(prompt.logic.state.pendingRequests).toEqual([]),
  );
  expect(prompt.errorsOfGoneItems()).toEqual([
    { key: team.requestId, message: NOT_WAITING },
  ]);
  expect(prompt.close).not.toHaveBeenCalled();
});

it("closes only when the last request is denied", async () => {
  const team = await askToConnect(TEAM_ORIGIN);
  const lab = await askToConnect(LAB_ORIGIN);
  const { logic, close, shownRequests } = await openPrompt();

  const denying = logic.denyRequest(team.requestId);
  expect(shownRequests()).toEqual([lab.requestId]);
  await denying;
  expect(await team.answer).toEqual({ status: "denied" });
  expect(logic.state.pendingRequests).toHaveLength(1);
  expect(close).not.toHaveBeenCalled();

  await logic.denyRequest(lab.requestId);
  expect(await lab.answer).toEqual({ status: "denied" });
  await vi.waitFor(() => expect(close).toHaveBeenCalled());
});

it("waits to close after a denial until an in-flight acceptance finishes", async () => {
  const team = await askToConnect(TEAM_ORIGIN);
  const lab = await askToConnect(LAB_ORIGIN);
  const release = storage.holdWrites(MEMEX_PENDING_PAIRING_STORAGE_KEY);
  const { logic, close } = await openPrompt();

  const accepting = logic.acceptRequest(team.requestId);
  await logic.denyRequest(lab.requestId);
  expect(close).not.toHaveBeenCalled();

  release();
  await accepting;

  expect(await team.answer).toMatchObject({ status: "approved" });
  expect(logic.state.pendingRequests).toEqual([]);
  expect(close).toHaveBeenCalledOnce();
});

it.each(["approve-connect", "switch", "remove"] as const)(
  "shows why the background refuses to %s, and keeps the item",
  async (action) => {
    await runtime.connectServer(TEAM_ORIGIN);
    const { requestId } = await askToConnect(LAB_ORIGIN);
    const prompt = await openPrompt();
    const error = new Error("Disk full");
    storage.failWrites(error);

    const { acceptRequest, useServer, removeServer } = prompt.logic;
    const [key, start] = {
      "approve-connect": [requestId, acceptRequest] as const,
      switch: [HOSTED_ID, useServer] as const,
      remove: [TEAM_ID, removeServer] as const,
    }[action];
    await start(key);

    expect(prompt.errorOf(key)).toBe("Disk full");
    expect(prompt.shownRequests()).toEqual([requestId]);
    expect(prompt.shownServers()).toEqual([HOSTED_ID, TEAM_ID]);
    expect(prompt.activeServer()).toBe(TEAM_ID);
    expect(prompt.close).not.toHaveBeenCalled();
    // The background reports it, so the popup does not.
    expect(runtime.captureError).toHaveBeenCalledExactlyOnceWith(
      error,
      expect.objectContaining({ context: "self-hosting:change-servers" }),
    );
    expect(prompt.captureError).not.toHaveBeenCalled();
  },
);

it("stays open with the error of a denial that the background cannot store", async () => {
  const { answer, requestId } = await askToConnect(TEAM_ORIGIN);
  const prompt = await openPrompt();
  storage.failWrites(new Error("Disk full"));

  await prompt.logic.denyRequest(requestId);

  // The page already has its answer, so the request does not come back.
  expect(await answer).toEqual({ status: "denied" });
  expect(prompt.errorsOfGoneItems()).toEqual([
    { key: requestId, message: "Disk full" },
  ]);
  expect(prompt.close).not.toHaveBeenCalled();
});

it("shows and reports a command that gets no answer", async () => {
  const { requestId } = await askToConnect(TEAM_ORIGIN);
  const { logic, captureError, errorOf } = await openPrompt();
  runtime.browser.stopWorker();

  await logic.acceptRequest(requestId);

  expect(errorOf(requestId)).toBe("The extension did not respond");
  expect(captureError).toHaveBeenCalledWith({
    type: "captureError",
    error: new Error("The extension did not respond"),
    options: {
      context: "self-hosting:connect-prompt-approve-connect",
      errorClass: "yellow",
    },
  });
});

it("keeps the error of a request that expired in the meantime", async () => {
  const { requestId } = await askToConnect(TEAM_ORIGIN);
  const { logic, errorOf, errorsOfGoneItems } = await openPrompt();
  vi.setSystemTime(NOW + EXPIRY_MS + 1);

  await logic.acceptRequest(requestId);
  expect(errorOf(requestId)).toBe(NOT_WAITING);
  await vi.advanceTimersByTimeAsync(EXPIRY_MS);
  await vi.waitFor(() => expect(logic.state.pendingRequests).toEqual([]));

  expect(errorsOfGoneItems()).toEqual([
    { key: requestId, message: NOT_WAITING },
  ]);
});

it("switches to a server and removes one", async () => {
  await runtime.connectServer(LAB_ORIGIN);
  await runtime.connectServer(TEAM_ORIGIN);
  const { logic, close, shownServers, activeServer } = await openPrompt();
  const canRemove = () =>
    logic.state.store?.profiles.map((profile) =>
      logic.canRemoveServer(logic.state, profile),
    );
  expect(shownServers()).toEqual([HOSTED_ID, LAB_ID, TEAM_ID]);
  expect(canRemove()).toEqual([false, true, true]);

  await logic.useServer(LAB_ID);
  expect(activeServer()).toBe(LAB_ID);

  const removing = logic.removeServer(LAB_ID);
  expect(shownServers()).toEqual([HOSTED_ID, TEAM_ID]);
  await removing;

  expect(logic.state.store?.profiles.map(({ id }) => id)).toEqual([
    HOSTED_ID,
    TEAM_ID,
  ]);
  expect(activeServer()).toBe(HOSTED_ID);
  expect(runtime.signedInAccount(LAB_ORIGIN, LAB_ID)).toBeUndefined();
  expect(close).not.toHaveBeenCalled();
});

it("does not offer the removal of the server that the extension was built for", async () => {
  configure({ hostedAppOrigin: TEAM_ORIGIN });
  const { logic, shownServers } = await openPrompt();

  expect(shownServers()).toEqual([TEAM_ID]);
  const [team] = logic.state.store!.profiles;
  expect(team.kind).toBe("self-hosted");
  expect(logic.canRemoveServer(logic.state, team)).toBe(false);
});

it("shows a new compatibility answer of a server while it is open", async () => {
  await runtime.connectServer(TEAM_ORIGIN);
  const { logic } = await openPrompt();
  expect(logic.state.compatibility).toEqual({});

  const compatibility = {
    profileId: TEAM_ID,
    status: "extension_update_required" as const,
    blocked: true,
    componentToUpdate: "extension" as const,
    message: "Update the extension.",
    serverVersion: "2.1.0",
    extensionVersion: EXTENSION_VERSION,
    checkedAt: NOW,
  };
  await Effect.runPromise(
    runtime.backendProfiles.storeCompatibility(compatibility),
  );

  await vi.waitFor(() =>
    expect(logic.state.compatibility).toEqual({ [TEAM_ID]: compatibility }),
  );
});

it("shows and reports a failed load, and can load again", async () => {
  const { requestId } = await askToConnect(TEAM_ORIGIN);
  const read = vi
    .spyOn(chrome.storage.local, "get")
    .mockImplementation(() => Promise.reject(new Error("Storage is broken")));
  const { logic, captureError, shownRequests } = await openPrompt({
    waits: false,
  });
  await vi.waitFor(() => expect(logic.state.loadState).toBe("error"));
  expect(logic.state.loadError).toBe("Storage is broken");
  expect(captureError).toHaveBeenCalledOnce();

  read.mockRestore();
  await logic.load();

  expect(logic.state.loadError).toBeNull();
  expect(shownRequests()).toEqual([requestId]);
});
