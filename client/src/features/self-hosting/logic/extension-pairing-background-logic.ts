/**
 * The sign-in page of a Memex server connects the extension to it. The person
 * accepts each server that is not active. The page then sends a one-time code.
 */
import { Deferred, Effect } from "effect";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import {
  memexExtensionPairingMessageSchema,
  type MemexExtensionConnectProbeResponse,
  type MemexExtensionConnectRequestResponse,
  type MemexExtensionPairingCompleteResponse,
} from "@app/common/features/self-hosting/utils/pairing";
import type { MemexAuthSessionClient } from "@/features/auth/types";
import type { BackendProfileHttpServiceInterface } from "../services/types";
import type { BackendProfilesStorage } from "../storage/backend-profiles-storage";
import { attempt } from "../utils/attempt";
import {
  DeferredReload,
  STAY_AWAKE_INTERVAL_MS,
} from "../utils/deferred-reload";
import { discoverServer } from "../utils/discover-server";
import { LatestExchanges, type Exchange } from "../utils/latest-exchanges";
import { resolveBackendProfileStore } from "../utils/extension/backend-profile-store";
import {
  checkServerId,
  createApproval,
  createPendingRequestSummary,
  failWhenAborted,
  findActiveProfile,
  isMemexCloud,
  noAccessError,
  planServer,
  pruneExpiredApprovals,
  readConnectPage,
  refuse,
  servesOrigin,
  withActiveServer,
  type ApprovedPairing,
  type ConnectTarget,
  type ExtensionConnectWindowServiceInterface,
} from "../utils/extension-pairing-helpers";
import type {
  MemexBackendProfile,
  MemexBackendProfileStore,
  MemexPendingConnectRequestSummary,
} from "../utils/profiles";
import { nameServerNotInList } from "../utils/server-error";

const DENY_COOLDOWN_MS = 10_000;

const NOT_WAITING =
  "This request is no longer open. Go back to the sign-in page and connect again.";
const NO_ANSWER =
  "Nobody accepted the connection in time. Reload the page to ask again.";

type Sender = chrome.runtime.MessageSender;

type PendingRequest = {
  summary: MemexPendingConnectRequestSummary;
  target: ConnectTarget;
  answer: Deferred.Deferred<MemexExtensionConnectRequestResponse>;
};

type Dependencies = {
  storage: { backendProfiles: BackendProfilesStorage };
  services: {
    connectWindow: ExtensionConnectWindowServiceInterface;
    backendProfileHttp: Pick<
      BackendProfileHttpServiceInterface,
      "exchangePairingCode"
    >;
  };
  extensionId: string;
  /** The extension page that shows the connect requests. */
  promptUrl: string;
  getPairingAuth: (
    profile: MemexBackendProfile,
  ) => Pick<MemexAuthSessionClient, "restoreSession">;
  /** Restarts every extension context after a server change. */
  onServerChanged: () => void;
};

export class ExtensionPairingBackgroundLogic extends Logic<
  Dependencies,
  { stayAwakeState: TaskState; stayAwakeError: string | null }
> {
  /** By origin. Only this worker can answer them, so they end with it. */
  private readonly pending = new Map<string, PendingRequest>();
  private readonly deniedUntil = new Map<string, number>();
  private readonly exchanges =
    new LatestExchanges<MemexExtensionPairingCompleteResponse>(
      () => this.signal,
    );
  private promptWindowId: number | undefined;
  private readonly reload = new DeferredReload({
    hasWaitingRequests: () => this.pending.size > 0,
    stayAwake: () =>
      void this.executeTask("stayAwake", () =>
        this.deps.storage.backendProfiles.hasRequests().pipe(Effect.ignore),
      ),
    reload: () => this.deps.onServerChanged(),
  });

  constructor(deps: Dependencies) {
    super({
      deps,
      initialState: { stayAwakeState: "pristine", stayAwakeError: null },
    });
  }

  pendingRequests(): MemexPendingConnectRequestSummary[] {
    return [...this.pending.values()].map(({ summary }) => summary);
  }

  /** Only the page of the active server learns the account of the extension. */
  probe(
    sender: Sender,
  ): Effect.Effect<MemexExtensionConnectProbeResponse, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { signal } = this;
      const origin = yield* this.readPage(sender);
      const active = findActiveProfile(yield* this.loadStore());
      if (signal.aborted) return yield* refuse();
      if (!active || !servesOrigin(active, origin)) {
        return { status: "ok" as const, isActiveOrigin: false };
      }
      const accountId = yield* this.deps.storage.backendProfiles.getAccountId(
        active.authStorageKey,
      );
      return { status: "ok" as const, isActiveOrigin: true, accountId };
    });
  }

  requestConnect(
    sender: Sender,
  ): Effect.Effect<MemexExtensionConnectRequestResponse, unknown> {
    return Effect.gen({ self: this }, function* () {
      const origin = yield* this.readPage(sender);
      const store = yield* this.loadStore();
      const active = findActiveProfile(store);
      if (active && servesOrigin(active, origin)) {
        if (isMemexCloud(active)) {
          // The page asks after a new sign-in, which can be of another account.
          // Without its session the extension takes the account of the browser's
          // sign-in link. A sign-out would delete that link.
          yield* this.removeSession(active);
          return { status: "connected" as const };
        }
        return yield* this.approvePage({
          kind: active.kind,
          discovery:
            active.kind === "hosted"
              ? yield* this.describeHosted(active)
              : active.discovery,
          requestId: crypto.randomUUID(),
          origin,
          isAutomatic: true,
        });
      }
      if ((this.deniedUntil.get(origin) ?? 0) > Date.now()) {
        return { status: "denied" as const };
      }
      const request =
        this.pending.get(origin) ?? (yield* this.askForServer(origin, store));
      yield* this.showPrompt().pipe(
        Effect.tapError(() =>
          this.answer(request, { status: "error", message: NOT_WAITING }),
        ),
      );
      return yield* this.waitForAnswer(request);
    });
  }

  approve(requestId: string): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const request = yield* this.readRequest(requestId);
      let response: MemexExtensionConnectRequestResponse;
      if (isMemexCloud(request.target)) {
        yield* this.switchToMemexCloud(request.target);
        response = { status: "connected" };
      } else {
        response = yield* this.approvePage({
          ...request.target,
          requestId,
          origin: request.summary.origin,
          isAutomatic: false,
        });
      }
      if (!(yield* this.answer(request, response))) {
        return yield* Effect.fail(new Error(NOT_WAITING));
      }
    });
  }

  deny(requestId: string): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      const request = yield* this.readRequest(requestId);
      yield* this.answer(request, { status: "denied" });
    });
  }

  /** A closed prompt denies the requests that it still showed. */
  closePrompt(windowId: number): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      if (windowId !== this.promptWindowId) return Effect.void;
      this.promptWindowId = undefined;
      for (const request of this.pending.values()) {
        this.settle(request, { status: "denied" });
      }
      return this.publishRequests();
    });
  }

  forgetLostRequests(): Effect.Effect<void, unknown> {
    const { backendProfiles } = this.deps.storage;
    return backendProfiles.withRequestsLock(
      Effect.gen({ self: this }, function* () {
        const { signal } = this;
        const has = yield* backendProfiles.hasRequests();
        if (signal.aborted || !has) return;
        yield* backendProfiles.saveRequests(this.pendingRequests());
      }),
    );
  }

  /** Makes the server active. A newer code of the same server wins for both. */
  complete(
    message: unknown,
    sender: Sender,
  ): Effect.Effect<MemexExtensionPairingCompleteResponse, unknown> {
    const { getPairingAuth, services, storage } = this.deps;
    return Effect.gen({ self: this }, function* () {
      const ownerSignal = this.signal;
      const origin = yield* this.readPage(sender);
      const { data: payload } =
        memexExtensionPairingMessageSchema.safeParse(message);
      if (!payload || sender.tab?.id == null) return yield* refuse();
      const { instanceId, nonce, code } = payload;
      if (ownerSignal.aborted) return yield* refuse();
      const taken = yield* this.takeApproval({ nonce, origin, instanceId });
      if (!taken || ownerSignal.aborted) return yield* refuse();
      const { approved, signal, settle } = taken;
      this.reload.startExchange(nonce);
      return yield* Effect.gen({ self: this }, function* () {
        const session = yield* Effect.raceFirst(
          services.backendProfileHttp.exchangePairingCode({
            // The web app can have its own origin in a local runtime.
            publicOrigin: approved.discovery.publicOrigin,
            instanceId,
            nonce,
            code,
          }),
          failWhenAborted(signal),
        );
        if (ownerSignal.aborted) return yield* refuse();
        const isOtherServer = yield* storage.backendProfiles.withServersLock(
          Effect.gen({ self: this }, function* () {
            if (signal.aborted || ownerSignal.aborted) return yield* refuse();
            const store = yield* this.loadStore();
            const { server, previous } = yield* planServer(store, approved);
            if (signal.aborted || ownerSignal.aborted) return yield* refuse();
            yield* Effect.uninterruptible(
              Effect.gen({ self: this }, function* () {
                yield* attempt(() =>
                  getPairingAuth(server).restoreSession({
                    access_token: session.accessToken,
                    refresh_token: session.refreshToken,
                  }),
                );
                // oxlint-disable-next-line architecture/logic-signal, stack/logic-signal -- Rule W: finish the switch.
                yield* storage.backendProfiles.saveStore(
                  withActiveServer(store, server, previous),
                );
                if (
                  previous &&
                  previous.authStorageKey !== server.authStorageKey
                ) {
                  yield* this.removeSession(previous);
                }
              }),
            );
            return server.id !== store.activeProfileId;
          }),
        );
        if (isOtherServer) this.reload.request();
        return { status: "success" as const };
      }).pipe(
        settle,
        Effect.ensuring(Effect.sync(() => this.reload.endSignIn(nonce))),
      );
    });
  }

  private loadStore(): Effect.Effect<MemexBackendProfileStore, unknown> {
    return this.deps.storage.backendProfiles.getServers().pipe(
      Effect.flatMap((stored) =>
        resolveBackendProfileStore(stored ?? undefined),
      ),
      Effect.map(({ store }) => store),
    );
  }

  private readPage(sender: Sender) {
    return readConnectPage(sender, this.deps.extensionId);
  }

  private removeSession({ authStorageKey }: MemexBackendProfile) {
    return this.deps.storage.backendProfiles.removeAuthStorage(authStorageKey);
  }

  /** Removes the approval of this page so it works one time. */
  private takeApproval(
    page: Pick<ApprovedPairing, "nonce" | "origin" | "instanceId">,
  ): Effect.Effect<
    | ({
        approved: ApprovedPairing;
      } & Exchange<MemexExtensionPairingCompleteResponse>)
    | null,
    unknown
  > {
    const { backendProfiles } = this.deps.storage;
    return backendProfiles.withApprovalsLock(
      Effect.gen({ self: this }, function* () {
        const { signal } = this;
        const active = pruneExpiredApprovals(
          yield* backendProfiles.getApprovals(),
        );
        if (signal.aborted) return null;
        const { [page.nonce]: approved, ...others } = active;
        if (
          !approved ||
          approved.origin !== page.origin ||
          approved.instanceId !== page.instanceId
        ) {
          return null;
        }
        yield* backendProfiles.saveApprovals(others);
        return { approved, ...this.exchanges.start(page.origin) };
      }),
    );
  }

  /** Reloads after the last answer even if the prompt write fails. */
  private publishRequests(): Effect.Effect<void, unknown> {
    const { backendProfiles } = this.deps.storage;
    return backendProfiles
      .withRequestsLock(
        Effect.suspend(() =>
          backendProfiles.saveRequests(this.pendingRequests()),
        ),
      )
      .pipe(Effect.ensuring(Effect.sync(() => this.reload.flush())));
  }

  private showPrompt(): Effect.Effect<void, unknown> {
    const { backendProfiles } = this.deps.storage;
    return backendProfiles.withRequestsLock(
      Effect.gen({ self: this }, function* () {
        const { signal } = this;
        yield* backendProfiles.saveRequests(this.pendingRequests());
        if (signal.aborted) return;
        const current = this.promptWindowId;
        const shown = yield* this.deps.services.connectWindow.showConnectPrompt(
          this.deps.promptUrl,
          current,
        );
        // The person can close a known window while it comes to the front.
        if (current === undefined) this.promptWindowId = shown;
      }),
    );
  }

  /** Answers all pages that wait for this request. False when it was answered. */
  private settle(
    request: PendingRequest,
    response: MemexExtensionConnectRequestResponse,
  ): boolean {
    const { origin } = request.summary;
    if (this.pending.get(origin) !== request) return false;
    this.pending.delete(origin);
    if (response.status === "denied") {
      this.deniedUntil.set(origin, Date.now() + DENY_COOLDOWN_MS);
    }
    Deferred.doneUnsafe(request.answer, Effect.succeed(response));
    return true;
  }

  private answer(
    request: PendingRequest,
    response: MemexExtensionConnectRequestResponse,
  ): Effect.Effect<boolean, unknown> {
    return Effect.suspend(() =>
      this.settle(request, response)
        ? this.publishRequests().pipe(Effect.as(true))
        : Effect.succeed(false),
    );
  }

  private readRequest(
    requestId: string,
  ): Effect.Effect<PendingRequest, unknown> {
    return Effect.suspend(() => {
      const request = [...this.pending.values()].find(
        ({ summary }) =>
          summary.requestId === requestId && summary.expiresAt > Date.now(),
      );
      return request
        ? Effect.succeed(request)
        : Effect.fail(new Error(NOT_WAITING));
    });
  }

  private waitForAnswer(
    request: PendingRequest,
  ): Effect.Effect<MemexExtensionConnectRequestResponse, unknown> {
    // Chrome keeps the worker that a waiting page needs while it uses its APIs.
    const stayAwake: Effect.Effect<never> = this.deps.storage.backendProfiles
      .hasRequests()
      .pipe(
        Effect.ignore,
        Effect.delay(STAY_AWAKE_INTERVAL_MS),
        Effect.forever,
      );
    return Effect.raceFirst(
      Deferred.await(request.answer).pipe(
        Effect.timeoutOrElse({
          duration: Math.max(0, request.summary.expiresAt - Date.now()),
          orElse: () =>
            this.answer(request, { status: "error", message: NO_ANSWER }).pipe(
              Effect.andThen(Deferred.await(request.answer)),
            ),
        }),
      ),
      stayAwake,
    );
  }

  /** Lets the page of this origin sign the extension in one time. */
  private approvePage(
    request: Parameters<typeof createApproval>[0],
  ): Effect.Effect<MemexExtensionConnectRequestResponse, unknown> {
    const { backendProfiles } = this.deps.storage;
    return Effect.suspend(() => {
      const approval = createApproval(request);
      const { instanceId, nonce } = approval;
      return backendProfiles
        .withApprovalsLock(
          Effect.gen({ self: this }, function* () {
            const { signal } = this;
            const active = pruneExpiredApprovals(
              yield* backendProfiles.getApprovals(),
            );
            if (signal.aborted) return yield* refuse();
            yield* backendProfiles.saveApprovals({
              ...active,
              [approval.nonce]: approval,
            });
            this.reload.waitForCode(nonce);
          }),
        )
        .pipe(Effect.as({ status: "approved" as const, instanceId, nonce }));
    });
  }

  /**
   * The build describes Memex Cloud. The "hosted" server of a local build has
   * its own instance ID, which its pairing codes need, so it describes itself.
   */
  private describeHosted(
    profile: MemexBackendProfile,
  ): Effect.Effect<ConnectTarget["discovery"], unknown> {
    return isMemexCloud(profile)
      ? Effect.succeed(profile.discovery)
      : discoverServer(profile.discovery.publicOrigin);
  }

  /** Asks the server of this origin and adds its request to the prompt. */
  private askForServer(
    origin: string,
    store: MemexBackendProfileStore,
  ): Effect.Effect<PendingRequest, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { signal } = this;
      const existing = store.profiles.find((entry) =>
        servesOrigin(entry, origin),
      );
      const target: ConnectTarget =
        existing?.kind === "hosted"
          ? { kind: "hosted", discovery: yield* this.describeHosted(existing) }
          : { kind: "self-hosted", discovery: yield* discoverServer(origin) };
      const { discovery } = target;
      yield* checkServerId(store, target);
      if (signal.aborted) return yield* refuse();
      const isPermitted =
        yield* this.deps.services.connectWindow.hasOriginPermissions(
          discovery.permissionOrigins,
        );
      if (!isPermitted) return yield* Effect.fail(noAccessError(origin));
      // Another tab of the server can ask while this one waits for the checks.
      const other = this.pending.get(origin);
      if (other) return other;
      const request: PendingRequest = {
        target,
        answer: Deferred.makeUnsafe(),
        summary: createPendingRequestSummary({
          origin,
          discovery,
          isAlreadyConnected: existing !== undefined,
        }),
      };
      this.pending.set(origin, request);
      return request;
    });
  }

  /**
   * Memex Cloud has no pairing codes. Without a session, the extension
   * signs in through the browser's sign-in link when it starts.
   */
  private switchToMemexCloud({
    discovery: { publicOrigin },
  }: ConnectTarget): Effect.Effect<void, unknown> {
    const { backendProfiles } = this.deps.storage;
    return backendProfiles.withServersLock(
      Effect.gen({ self: this }, function* () {
        const { signal } = this;
        const store = yield* this.loadStore();
        const hosted = store.profiles.find(
          (entry) =>
            entry.kind === "hosted" &&
            entry.discovery.publicOrigin === publicOrigin,
        );
        if (!hosted) {
          return yield* Effect.fail(
            new Error(nameServerNotInList(publicOrigin)),
          );
        }
        if (signal.aborted) return;
        yield* Effect.uninterruptible(
          Effect.gen({ self: this }, function* () {
            yield* this.removeSession(hosted);
            // oxlint-disable-next-line architecture/logic-signal, stack/logic-signal -- Rule W: finish the switch.
            yield* backendProfiles.saveStore(
              withActiveServer(
                store,
                { ...hosted, lastUsedAt: Date.now() },
                hosted,
              ),
            );
          }),
        );
        if (hosted.id !== store.activeProfileId) this.reload.request();
      }),
    );
  }
}
