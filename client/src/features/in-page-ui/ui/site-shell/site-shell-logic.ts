import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { AttachedPage } from "@/features/global-ui-state/ui/content-script-logic-types";
import type { SharedLogicStore } from "@/features/global-ui-state/ui/shared-logic-store";
import type { UserDoc } from "@app/common/features/users/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { SiteLogicLifecycle } from "@/features/core/live/services/content-script/site-logic-lifecycle";
import type { AuthBackgroundEvent } from "@/features/auth/logic/types";
import {
  buildLoadedContentEntityCacheEntries,
  resolveCurrentContentEntity,
  type CachedContentEntity,
} from "@/features/core/utils/content-entity-cache";
import { waitForAbort } from "@/features/core/utils/cache-read";
import { waitForState } from "@/features/core/utils/wait-for-state";
import { LogicWithRPC } from "@/features/core/utils/rpc/logic-with-rpc";
import type { RemotelyCallableInterface } from "@/features/core/utils/rpc/types";
import {
  getBrowserDeviceInfoSnapshot,
  subscribeToBrowserDeviceInfo,
} from "@/features/core/utils/device-info";
import type { ExtGlobalUIState } from "@/features/global-ui-state/types";
import { followDefaultPrompt } from "@/features/global-ui-state/utils/follow-default-prompt";
import type { PageInteractionsEvent } from "@/features/page-interactions/logic/types";
import type { SettingsBackgroundEvent } from "@/features/settings/logic/types";
import type { SettingsGlobalPluginInterface } from "@/features/settings/types";
import { areShortcutsAllowedForPage } from "@/features/settings/utils/settings-shortcut-bindings";
import {
  applyUIThemeToDocument,
  resolveUIThemePreference,
  subscribeToSystemUIThemeChange,
  type UIThemePreference,
} from "@/features/ui-theme/utils/ui-theme-bootstrap";
import type { RpcEvent } from "@/features/web-extension-rpc/types";
import type {
  EarlyKey,
  InPageStandbyHandoff,
  PageWakeSettings,
} from "../../types";
import {
  getSiteShellEventRoute,
  isSaveMessageEvent,
} from "./site-shell-events";
import { listenToEarlyKeys } from "../../utils/early-keys";
import { createInitialState } from "./site-shell-initial-state";
import { SiteShellEarlyKeys } from "./site-shell-early-keys";
import { SiteShellPageController } from "./site-shell-page-controller";
import { SiteShellSaveController } from "./site-shell-save-controller";
import type {
  SiteShellBackground,
  SiteShellServices,
  SiteShellState,
} from "./types";

export interface SiteShellLogicDeps {
  bgModules: SiteShellBackground;
  services: SiteShellServices;
  /** The logic that adds the buttons of this site. */
  siteLogics: SiteLogicLifecycle;
  /** Resolves when that logic loaded, or failed to. The page load reads it. */
  siteLogicsLoaded: Promise<void>;
  /** Gives that logic the events and the state of the shell. */
  connectSiteLogics(shell: SiteShellLogic): Effect.Effect<void, unknown>;
  /** The same plugin as in the full in-page UI. */
  createSettingsPlugin(
    getHost: () => SiteShellPluginHost,
  ): SettingsGlobalPluginInterface;
  themePreference: UIThemePreference;
  getThemeTarget(): ShadowRoot | null;
  takePageStatus?: InPageStandbyHandoff["takePageStatus"];
  /** Only the full in-page UI can do what the person or the page asked for. */
  onFullRuntimeEvent(event: ExtUIEvent): void;
  /** The full in-page UI has to hear of it when it loads. */
  onCarriedEvent(event: ExtUIEvent): void;
  /** How a save goes after the full Logic took over. */
  onSaveEvent(event: ExtUIEvent): void;
  onPageNeedsFullRuntime(): void;
  onPageSettings(settings: PageWakeSettings | null): void;
}

type SiteShellPlugins = { settings: SettingsGlobalPluginInterface };

/** What the settings plugin reads from the shell, and changes on it. */
interface SiteShellPluginHost {
  getState(): SiteShellState;
  setSharedState(updates: Partial<ExtGlobalUIState>): void;
  events: SiteShellLogic["events"];
  isPageReadyForStorageOps(): boolean;
}

/** An event of a background module, as the module or its RPC client gives it. */
const readEvent = <Event>(event: Event | RpcEvent): Event =>
  ((event as RpcEvent).type === "RPC_EVENT"
    ? (event as RpcEvent).args[0]
    : event) as Event;

/**
 * Runs the buttons that Memex adds to a site. It reads the account, the
 * settings and the saved status of the page, and shows the message of a save.
 * The full Logic attaches to it for everything else: it takes over that work
 * and keeps its state in `store`. The buttons stay here.
 */
export class SiteShellLogic extends LogicWithRPC<
  SiteShellLogicDeps,
  SiteShellState,
  ExtUIEvent,
  RemotelyCallableInterface<ExtUIEvent>,
  SiteShellPlugins
> {
  /** `site-shell-upgrade.ts` answers the calls of the background. */
  readonly remoteInterface = this.createRemoteInterface({
    events: this.events,
  });
  private readonly page: SiteShellPageController;
  private readonly saves: SiteShellSaveController;
  private readonly earlyKeys: SiteShellEarlyKeys;
  /** The full Logic follows the account, the page and the saves. */
  private isTakenOver = false;
  /** The app left the page, and only running saves end here. */
  private isReleased = false;
  private readonly ownWork: (() => void)[] = [];
  private accountChanges = 0;

  constructor(deps: SiteShellLogicDeps) {
    let host: SiteShellPluginHost;
    super({
      deps,
      initialState: createInitialState(deps.themePreference),
      plugins: {
        settings: ({ createSettingsPlugin }) =>
          createSettingsPlugin(() => host),
      },
    });
    host = {
      getState: () => this.state,
      setSharedState: (updates) =>
        this.setState(updates as Partial<SiteShellState>),
      events: this.events,
      isPageReadyForStorageOps: this.isPageReadyForStorageOps,
    };
    const shared = {
      bgModules: deps.bgModules,
      events: this.events,
      services: deps.services,
      getSignal: () => this.signal,
      getState: () => this.state,
      setState: (updates: Partial<SiteShellState>) => this.applyState(updates),
    };
    this.page = new SiteShellPageController({
      ...shared,
      takePageStatus: deps.takePageStatus,
      onPageNeedsFullRuntime: () => {
        if (this.isWorking) deps.onPageNeedsFullRuntime();
      },
      onPageSettings: (settings) => {
        if (this.isWorking) deps.onPageSettings(settings);
      },
    });
    this.saves = new SiteShellSaveController({
      ...shared,
      addContentEntitiesToCache: this.addContentEntitiesToCache,
    });
    this.earlyKeys = new SiteShellEarlyKeys({
      emit: (event) => this.events.emitDetached(event),
      getWorkingSettings: () => {
        const settings = this.getAccountSettings();
        const { browserLocation } = deps.services;
        return settings &&
          areShortcutsAllowedForPage(settings, {
            browserLocation,
            isPageReadyForStorageOps: this.isPageReadyForStorageOps,
          })
          ? settings
          : null;
      },
    });
    // The standby hands over what waited before the shell initializes.
    this.listen(this.events, this.handleEvent);
    listenToEarlyKeys((key) => {
      if (this.isWorking) this.keepEarlyKey(key);
    }, this.signal);
  }

  private get isWorking(): boolean {
    return !this.isTakenOver && !this.isReleased;
  }

  /** Where the full Logic keeps its state, without the events. */
  readonly store: Omit<
    SharedLogicStore<SiteShellState, ExtUIEvent>,
    "events" | "state"
  > = {
    executeTask: (name, task) => this.executeTask(name, task),
    setState: (updates) => this.setState(updates),
    subscribe: (listener) => this.subscribe(listener),
  };

  private isPageReadyForStorageOps = (): boolean =>
    this.state.pageReadyForStorageOps;

  /** A shortcut from before this Logic runs when the page is ready. */
  keepEarlyKey(key: EarlyKey): void {
    this.earlyKeys.keep(key);
  }

  /** Runs before the site logic emits its first event. */
  protected async onInitialize(): Promise<void> {
    const { bgModules } = this.deps;
    const { signal } = this;
    if (this.isWorking) {
      const loadPage = () => this.followAddress();
      window.addEventListener("popstate", loadPage, { signal });
      window.addEventListener("hashchange", loadPage, { signal });
      const work = [
        // New settings can turn the shortcuts on.
        this.plugins.settings.subscribe(() => this.earlyKeys.run()),
        subscribeToSystemUIThemeChange(this.applySystemTheme),
        subscribeToBrowserDeviceInfo(() =>
          this.setState({ deviceInfo: getBrowserDeviceInfoSnapshot() }),
        ),
        bgModules.auth.events.listen((event) =>
          this.handleAuthEvent(readEvent(event)),
        ),
        bgModules.settings.events.listen((event) =>
          this.handleSettingsEvent(readEvent(event)),
        ),
        bgModules.pageInteractions.events.listen((event) =>
          this.handlePageEvent(readEvent(event)),
        ),
        followDefaultPrompt({
          ...this.store,
          bgModules,
          getState: () => this.state,
          report: (...args) => this.report(...args),
        }),
      ];
      this.ownWork.push(...work.map((stop) => this.registerCleanup(stop)));
    }
    await runBoundaryEffect(this.startEffect(signal));
  }

  protected async onCleanup(): Promise<void> {
    this.earlyKeys.clear();
    this.release();
  }

  /** A failed part is reported, and the others still start. */
  private startEffect(signal: AbortSignal): Effect.Effect<void, unknown> {
    const { keyboardShortcuts } = this.deps.services;
    return Effect.gen({ self: this }, function* () {
      // The buttons of the shell start it too, but later than the first keys.
      yield* Effect.tryPromise({
        try: () => keyboardShortcuts.initialize(),
        catch: (error) => error,
      });
      if (signal.aborted) return;
      yield* Effect.all(
        [this.loadUserEffect(signal), this.startSiteEffect(signal)],
        { concurrency: "unbounded" },
      );
      if (signal.aborted || !this.isWorking) return;
      this.page.load();
    }).pipe(Effect.raceFirst(waitForAbort(signal)));
  }

  /** A click on a button of the site needs no account. */
  private startSiteEffect(signal: AbortSignal): Effect.Effect<void> {
    const { connectSiteLogics, siteLogics, siteLogicsLoaded } = this.deps;
    return Effect.gen({ self: this }, function* () {
      yield* Effect.tryPromise({
        try: () => siteLogics.initialize(),
        catch: (error) => error,
      });
      yield* Effect.tryPromise({
        try: () => siteLogicsLoaded,
        catch: (error) => error,
      });
      if (signal.aborted || this.isReleased) return;
      yield* connectSiteLogics(this);
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => this.report(error, "site-shell:start")),
      ),
    );
  }

  private loadUserEffect(signal: AbortSignal): Effect.Effect<void> {
    const { auth } = this.deps.bgModules;
    const changes = this.accountChanges;
    this.setState({ loadState: "running" });
    return Effect.gen({ self: this }, function* () {
      const cachedUser = yield* Effect.tryPromise({
        try: () => auth.readCachedCurrentUserForBoot(),
        catch: (error) => error,
      });
      if (signal.aborted || changes !== this.accountChanges) return;
      let user = cachedUser;
      if (user == null) {
        user = yield* Effect.tryPromise({
          try: () => auth.getCurrentUser(false),
          catch: (error) => error,
        });
        if (signal.aborted || changes !== this.accountChanges) return;
      }
      this.showUser(user);
      yield* this.loadSettingsEffect();
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          if (signal.aborted || changes !== this.accountChanges) return;
          this.setState({
            loadState: "error",
            loadError: error instanceof Error ? error.message : String(error),
          });
          this.report(error, "site-shell:load-user");
        }),
      ),
    );
  }

  private showUser(user: UserDoc | null): void {
    this.setState({
      user: user as SiteShellState["user"],
      hasAuthSession: user != null,
      loadError: null,
      loadState: "success",
    });
  }

  /** The settings of an account, which its profile usually brings. */
  private loadSettingsEffect(): Effect.Effect<void> {
    const { settings } = this.plugins;
    return this.useSettingsEffect(() => settings.loadSettings());
  }

  private useSettingsEffect(work: () => Promise<void>): Effect.Effect<void> {
    return Effect.tryPromise({ try: work, catch: (error) => error }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => this.report(error, "site-shell:load-settings")),
      ),
    );
  }

  /** The plugin keeps those of an earlier account until the next load. */
  private getAccountSettings() {
    return this.plugins.settings.getSettingsOf(this.state.user?.id);
  }

  private report(error: unknown, context: string): void {
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context, errorClass: "yellow" },
    });
  }

  private applyState(updates: Partial<SiteShellState>): void {
    const wasReady = this.state.pageReadyForStorageOps;
    this.setState(updates);
    const isReady = this.state.pageReadyForStorageOps;
    if (isReady === wasReady) return;
    if (isReady && !this.getAccountSettings()) return;
    this.plugins.settings.refreshShortcutBindings();
    this.earlyKeys.run();
  }

  private applySystemTheme = (): void => {
    const colorTheme = resolveUIThemePreference(
      this.state.colorThemePreference,
    );
    this.setState({ colorTheme });
    applyUIThemeToDocument(colorTheme, { target: this.deps.getThemeTarget() });
  };

  // ---- The background
  private handleAuthEvent(event: AuthBackgroundEvent): void {
    if (event.type !== "authStateChanged" || !this.isWorking) return;
    this.accountChanges += 1;
    const isSameAccount =
      this.state.loadState === "success" &&
      this.state.user?.id === event.user?.id;
    this.showUser(event.user);
    if (isSameAccount) {
      const { settings } = this.plugins;
      void runBoundaryEffect(
        this.useSettingsEffect(() => settings.syncFromUserProfile(event.user)),
      );
      return;
    }
    void runBoundaryEffect(this.loadSettingsEffect());
    if (this.state.csLoadState === "pristine") return;
    // The message is about a post of the earlier account.
    this.saves.hide();
    this.page.load({ again: true });
  }

  private handleSettingsEvent(event: SettingsBackgroundEvent): void {
    if (event.type !== "settingsChanged" || !this.isWorking) return;
    if (event.userId !== this.state.user?.id) return;
    this.page.readSettingsAgain();
  }

  private handlePageEvent(event: PageInteractionsEvent): void {
    if (!this.isWorking) return;
    if (event.type === "entityCreated" || event.type === "entityUpdated") {
      this.showSavedEntity(event.entity);
      this.events.emitDetached({ type: event.type, entity: event.entity });
      return;
    }
    this.saves.handleProcessingEvent(event);
  }

  /** Somebody saved the open page, here or in another tab. */
  private showSavedEntity(entity: ContentEntity): void {
    const current = resolveCurrentContentEntity(this.state);
    if (!current || current.external_id !== entity.external_id) return;
    const { [current.id]: _current, ...others } = this.state.contentEntities;
    this.setState({
      currentContentEntity: entity.id,
      contentEntities: {
        ...others,
        [entity.id]: { ...entity, unsaved: false } as CachedContentEntity,
      },
    });
  }

  // ---- The page
  /** The address of the tab changed without a new document. */
  followAddress(): void {
    // The first load waits for the account.
    if (!this.isWorking || this.state.csLoadState === "pristine") return;
    this.page.load();
  }

  addContentEntitiesToCache = (entities: ContentEntity[]): void => {
    const entries = buildLoadedContentEntityCacheEntries(entities);
    const contentEntities = { ...this.state.contentEntities };
    for (const [id, entity] of entries) {
      contentEntities[id] = {
        ...contentEntities[id],
        ...entity,
      } as CachedContentEntity;
    }
    this.setState({ contentEntities });
  };

  activateContent = (id: string, isReady: boolean | undefined): void =>
    this.applyState({
      currentContentEntity: id,
      ...(isReady === undefined ? {} : { pageReadyForStorageOps: isReady }),
    });

  setOverlayIds = (overlayIds: string[]): void => this.setState({ overlayIds });

  /** Shows the page as saved until the full in-page UI saves it. */
  showPageAsSaved(isSaved: boolean): void {
    const page = this.state.currentContentEntity;
    this.setState({
      optimisticSavedContentEntityIds: new Set(isSaved && page ? [page] : []),
    });
  }

  // ---- The events of the site and of the shell
  private handleEvent = (event: ExtUIEvent): void => {
    if (event.type === "showSaveNotification") this.saves.track(event);
    if (this.isReleased) return;
    switch (getSiteShellEventRoute(event)) {
      case "upgrade":
        this.deps.onFullRuntimeEvent(event);
        return;
      case "carry":
        this.deps.onCarriedEvent(event);
        return;
      case "shell":
        break;
    }
    if (this.isTakenOver) {
      if (isSaveMessageEvent(event)) this.deps.onSaveEvent(event);
      return;
    }
    if (event.type === "showSaveNotification") this.saves.show(event);
    else if (event.type === "hideSaveNotification") this.saves.hide();
    else if (event.type === "page_urlChanged") this.followAddress();
  };

  hideSaveNotification = (): void => {
    if (this.isWorking) this.saves.hide();
  };

  setSaveNotificationInteraction = (
    kind: "hover" | "focus",
    isActive: boolean,
  ): void => {
    if (this.isWorking) this.saves.setInteraction(kind, isActive);
  };

  // ---- The handover
  /**
   * Ends the work that the full Logic does from now on. Both have one state,
   * so the buttons stay as they are. Null when the account did not load.
   */
  takeOver(): Effect.Effect<AttachedPage | null> {
    const isAccountRead = () =>
      ["success", "error"].includes(this.state.loadState) || undefined;
    return waitForState(this.store, isAccountRead).pipe(
      Effect.map(() => this.endOwnWork()),
      Effect.raceFirst(waitForAbort(this.signal).pipe(Effect.as(null))),
    );
  }

  private endOwnWork(): AttachedPage | null {
    if (this.signal.aborted) return null;
    this.isTakenOver = true;
    for (const stop of this.ownWork.splice(0)) stop();
    for (const event of this.saves.handOver()) this.deps.onSaveEvent(event);
    const page = this.page.handOver();
    if (this.state.loadState === "success") {
      return { ...page, userId: this.state.user?.id };
    }
    page.stopRead();
    return null;
  }

  /** The full in-page UI handles shortcuts, also those from before. */
  runEarlyKeys(): void {
    this.earlyKeys.run();
  }

  /** The saves that run still end here, and `events` tells their results. */
  release(): void {
    if (this.isReleased) return;
    this.isReleased = true;
    this.page.stop();
    this.saves.cleanUp();
    void runBoundaryEffect(
      Effect.tryPromise({
        try: () => this.deps.siteLogics.cleanup(),
        catch: (error) => error,
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => this.report(error, "site-shell:stop-sites")),
        ),
      ),
    );
  }

  waitForPendingSaves(): Promise<void> {
    return this.saves.waitForPending();
  }
}
