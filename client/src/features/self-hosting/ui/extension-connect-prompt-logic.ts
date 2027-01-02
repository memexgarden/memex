import { Effect } from "effect";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import { runTask } from "@app/common/features/core/logic/logic-task";
import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import type { ExtUIContextType } from "@/features/core/live/ui/types";
import { KeyedSavesPlugin } from "@/features/core/logic/keyed-saves-plugin";
import type { ExtensionConnectPromptServiceInterface } from "../services/types";
import {
  MEMEX_BACKEND_PROFILE_COMMAND,
  type MemexBackendProfileCommand,
} from "../utils/backend-profile-command";
import { createServerError } from "../utils/server-error";
import type {
  CompatibilityStore,
  MemexBackendProfile,
  MemexBackendProfileStore,
  MemexPendingConnectRequestSummary,
} from "../utils/profiles";

type ConnectPromptResponse = {
  ok?: boolean;
  error?: string;
  store?: MemexBackendProfileStore;
  pendingRequests?: MemexPendingConnectRequestSummary[];
  compatibility?: CompatibilityStore;
};

type ConnectPromptAction =
  "approve-connect" | "deny-connect" | "switch" | "remove";

interface ExtensionConnectPromptState {
  loadState: TaskState;
  loadError: string | null;
  store: MemexBackendProfileStore | null;
  pendingRequests: MemexPendingConnectRequestSummary[];
  compatibility: CompatibilityStore;
  /** The last action of each request and server, by the key of its save. */
  actionByKey: Readonly<Record<string, ConnectPromptAction>>;
}

type Dependencies = {
  bgModules: Pick<ExtUIContextType["bgModules"], "errorHandling">;
  services: Pick<ExtUIContextType["services"], "logger"> & {
    connectPrompt: ExtensionConnectPromptServiceInterface;
  };
};

type Plugins = { saves: KeyedSavesPlugin };
type SavesState = KeyedSavesPlugin["state"];

/**
 * Separates a refusal, which the background already reported and the popup only
 * shows, from a message that failed, which only the popup can report.
 */
const REFUSED_BY_BACKGROUND = "REFUSED_BY_BACKGROUND";

const isRefusedByBackground = (error: unknown) =>
  error instanceof Error &&
  "code" in error &&
  error.code === REFUSED_BY_BACKGROUND;

/** The servers that ask to connect, above the servers of this extension. */
export class ExtensionConnectPromptLogic extends Logic<
  Dependencies,
  ExtensionConnectPromptState,
  never,
  Plugins
> {
  private readonly loadRequest = new LatestRequest(() => this.signal);
  /** The user answered a request last, so the popup has no more use when none waits. */
  private closesWhenEmpty = false;

  constructor(deps: Dependencies) {
    super({
      deps,
      initialState: {
        loadState: "pristine",
        loadError: null,
        store: null,
        pendingRequests: [],
        compatibility: {},
        actionByKey: {},
      },
      plugins: {
        saves: ({ services }) => new KeyedSavesPlugin({ services }),
      },
    });
  }

  protected async onInitialize(): Promise<void> {
    this.registerCleanup(
      this.deps.services.connectPrompt.onServersChanged(() => void this.load()),
    );
    void this.load();
  }

  private sendCommand(
    command: MemexBackendProfileCommand,
  ): Effect.Effect<ConnectPromptResponse, unknown> {
    return this.deps.services.connectPrompt
      .sendCommand<ConnectPromptResponse>(command)
      .pipe(
        Effect.flatMap((response) =>
          response?.ok
            ? Effect.succeed(response)
            : Effect.fail(
                response?.error
                  ? createServerError(response.error, {
                      code: REFUSED_BY_BACKGROUND,
                    })
                  : new Error("The extension did not respond"),
              ),
        ),
      );
  }

  /** The newest read wins, because each change of the storage starts one. */
  load = async (): Promise<void> => {
    const signal = this.loadRequest.start();
    await runTask({
      task: () => this.loadEffect(signal),
      signal,
      deps: this.deps,
      name: "load",
    });
  };

  private loadEffect(signal: AbortSignal): Effect.Effect<void, unknown> {
    return Effect.gen({ self: this }, function* () {
      if (signal.aborted) return;
      this.setState({ loadState: "running" });
      const { store, pendingRequests, compatibility } = yield* this.sendCommand(
        {
          type: MEMEX_BACKEND_PROFILE_COMMAND,
          action: "connect-prompt-state",
        },
      );
      if (signal.aborted) return;
      if (!store || !pendingRequests) {
        return yield* Effect.fail(
          new Error("The extension did not send its Memex servers"),
        );
      }
      this.setState({
        store,
        pendingRequests,
        compatibility: compatibility ?? {},
        loadState: "success",
        loadError: null,
      });
      this.closeWhenDone();
    }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (signal.aborted) return;
          this.captureError(error, "self-hosting:connect-prompt-load");
          this.setState({
            loadState: "error",
            loadError: error instanceof Error ? error.message : String(error),
          });
        }),
      ),
    );
  }

  acceptRequest = (requestId: string): Promise<void> =>
    this.runAction(requestId, {
      type: MEMEX_BACKEND_PROFILE_COMMAND,
      action: "approve-connect",
      requestId,
    });

  denyRequest = (requestId: string): Promise<void> =>
    this.runAction(requestId, {
      type: MEMEX_BACKEND_PROFILE_COMMAND,
      action: "deny-connect",
      requestId,
    });

  useServer = (profileId: string): Promise<void> =>
    this.runAction(profileId, {
      type: MEMEX_BACKEND_PROFILE_COMMAND,
      action: "switch",
      profileId,
    });

  removeServer = (profileId: string): Promise<void> =>
    this.runAction(profileId, {
      type: MEMEX_BACKEND_PROFILE_COMMAND,
      action: "remove",
      profileId,
    });

  private async runAction(
    key: string,
    command: Extract<
      MemexBackendProfileCommand,
      { action: ConnectPromptAction }
    >,
  ): Promise<void> {
    this.setState({
      actionByKey: { ...this.state.actionByKey, [key]: command.action },
    });
    const isDone = await this.plugins.saves.save(key, () =>
      this.sendCommand(command).pipe(
        Effect.asVoid,
        Effect.tapError((error) =>
          Effect.sync(() => {
            // The background reports the changes that it refuses.
            if (isRefusedByBackground(error)) return;
            this.captureError(
              error,
              `self-hosting:connect-prompt-${command.action}`,
            );
          }),
        ),
        // The control stays busy until the new list shows. After a failure the
        // list can also be behind, for example when a request expired.
        Effect.ensuring(
          // A storage event during the command cancels each earlier read.
          Effect.suspend(() => this.loadEffect(this.loadRequest.start())).pipe(
            Effect.ignore,
          ),
        ),
      ),
    );
    if (!isDone) return;
    this.closesWhenEmpty =
      command.action === "approve-connect" || command.action === "deny-connect";
    this.closeWhenDone();
  }

  /** Another action can still fail, and only this popup shows its error. */
  private closeWhenDone(): void {
    if (
      !this.closesWhenEmpty ||
      this.signal.aborted ||
      this.state.loadState !== "success" ||
      this.state.pendingRequests.length > 0 ||
      Object.keys(this.plugins.saves.state.pendingByKey).length > 0 ||
      Object.keys(this.plugins.saves.state.errorsByKey).length > 0
    ) {
      return;
    }
    this.deps.services.connectPrompt.closeWindow();
  }

  private captureError(error: unknown, context: string): void {
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      // The popup shows the message itself, so no toast repeats it.
      options: { context, errorClass: "yellow" },
    });
  }

  getRunningAction(
    state: ExtensionConnectPromptState,
    saves: SavesState,
    key: string,
  ): ConnectPromptAction | null {
    return saves.pendingByKey[key] ? (state.actionByKey[key] ?? null) : null;
  }

  /** A denied request leaves at once, and comes back when the denial fails. */
  getShownRequests(
    state: ExtensionConnectPromptState,
    saves: SavesState,
  ): MemexPendingConnectRequestSummary[] {
    return state.pendingRequests.filter(
      ({ requestId }) =>
        this.getRunningAction(state, saves, requestId) !== "deny-connect",
    );
  }

  /** A removed server leaves at once, and comes back when the removal fails. */
  getShownServers(
    state: ExtensionConnectPromptState,
    saves: SavesState,
  ): MemexBackendProfile[] {
    return (state.store?.profiles ?? []).filter(
      ({ id }) => this.getRunningAction(state, saves, id) !== "remove",
    );
  }

  canRemoveServer(
    state: ExtensionConnectPromptState,
    profile: MemexBackendProfile,
  ): boolean {
    return (
      profile.kind === "self-hosted" &&
      profile.discovery.publicOrigin !== state.store?.defaultPublicOrigin
    );
  }

  /** The errors of requests and servers that are no longer in the lists. */
  getErrorsOfGoneItems(
    state: ExtensionConnectPromptState,
    saves: SavesState,
  ): { key: string; message: string }[] {
    const listed = new Set([
      ...state.pendingRequests.map(({ requestId }) => requestId),
      ...(state.store?.profiles ?? []).map(({ id }) => id),
    ]);
    return Object.entries(saves.errorsByKey).flatMap(([key, message]) =>
      listed.has(key) ? [] : [{ key, message }],
    );
  }
}
