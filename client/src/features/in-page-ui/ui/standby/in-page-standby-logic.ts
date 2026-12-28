import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { LatestRequest } from "@app/common/features/cancellation/utils/latest-request";
import type { TaskState } from "@app/common/features/core/logic/logic";
import type { UserSettings } from "@app/common/features/users/types";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { KeyboardShortcutsServiceInterface } from "@/features/keyboard-shortcuts/types";
import type {
  InPageStandbyHandoff,
  IsOpenPage,
  PageStandbyPlan,
  PageStandbySettings,
  PageStandbyStatus,
  StandbyTriggerHandoff,
} from "../../types";
import { pageNeedsUi } from "../../utils/page-needs-ui";
import { getLiveTextSelectionRange } from "../../utils/live-text-selection";
import {
  HeldKeyboardShortcuts,
  type StandbyShortcutBindings,
} from "./held-keyboard-shortcuts";
import { StandbyActions, type ActionOptions } from "./standby-actions";
import { STANDBY_UI_CALLS, type StandbyAnswers } from "./standby-messages";
import {
  followStandbyPageInput,
  getSelectedPageText,
  isModifierInput,
} from "./standby-page-input";
import type { StandbyChannel } from "./standby-channel";
import { StandbyStore } from "./standby-store";
import { StandbySelection } from "./standby-selection";
import type { LoadStandbyToolbar } from "./standby-toolbar-control";

type EventModule = "auth" | "settings" | "pageInteractions";
type BackgroundEvent<Module extends EventModule> = Parameters<
  Parameters<BackgroundModuleRemoteInterfaces[Module]["events"]["listen"]>[0]
>[0];

export interface StandbyBackground {
  readPagePlan(url: string, signal: AbortSignal): Promise<PageStandbyPlan>;
  /** Null when the read failed for an account that has since changed. */
  readPageStatus(
    url: string,
    signal: AbortSignal,
  ): Promise<PageStandbyStatus | null>;
  clearBadge(signal: AbortSignal): Promise<void>;
  listen<Module extends EventModule>(
    moduleName: Module,
    listener: (event: BackgroundEvent<Module>) => void,
  ): () => void;
}

export interface InPageStandbyDeps {
  pageWindow: Window & typeof globalThis;
  background: StandbyBackground;
  channel: StandbyChannel;
  keyboardShortcuts: KeyboardShortcutsServiceInterface;
  shortcutBindings: StandbyShortcutBindings;
  trigger: StandbyTriggerHandoff & { isPointerThere(): boolean };
  /**
   * The PDF viewer of the browser covers the page. The UI cannot mark its
   * text, so a saved page is no reason to load the UI there.
   */
  isBrowserPdf?: boolean;
  /** False after the browser replaced this version of the extension. */
  isExtensionConnected(): boolean;
  /** Resolves when the in-page UI started, or when somebody stopped it. */
  startUi(handoff: InPageStandbyHandoff): Promise<void>;
  loadToolbar: LoadStandbyToolbar;
  /** Takes the standby off the page. */
  remove(): void;
}

/** Where the person used Memex, for what the standby has to tell them. */
export type StandbyNoticePlace = "trigger" | "corner" | DOMRect;

export interface InPageStandbyState {
  settings: PageStandbySettings | null;
  /** The corner button shows once Memex knows that the page is not saved. */
  isPageUnsaved: boolean;
  loadUiState: TaskState;
  loadUiError: string | null;
  /** Somebody used Memex, so a load has to show its progress. */
  isPersonWaiting: boolean;
  noticePlace: StandbyNoticePlace;
  /** The person used Memex after an update replaced this version. */
  isOutdated: boolean;
  /** The toolbar for selected text also shows that a press on it waits. */
  isToolbarShown: boolean;
  isToolbarBroken: boolean;
  isUiReady: boolean;
}

/**
 * Stands in for the in-page UI until the page or the person needs it. It
 * keeps what the person does while the UI loads, and gives it to the UI once.
 * Its promises run without Effect. Reviewed: RX-15
 */
export class InPageStandbyLogic extends StandbyStore<
  InPageStandbyDeps,
  InPageStandbyState
> {
  private readonly planRequest = new LatestRequest(() => this.signal);
  /** Ends the page status reads, unless the in-page UI took over. */
  private statusOwner = new AbortController();
  private readonly statusRequest = new LatestRequest(
    () => this.statusOwner.signal,
  );
  private readonly actions = new StandbyActions(this.deps.pageWindow);
  private readonly selection = new StandbySelection({
    pageWindow: this.deps.pageWindow,
    actions: this.actions,
    loadToolbar: this.deps.loadToolbar,
    getSettings: () => this.state.settings,
    isExtensionConnected: this.deps.isExtensionConnected,
    getUserId: () =>
      this.userId === undefined
        ? (this.state.settings?.userId ?? null)
        : this.userId,
    isNoticeClosed: () => this.closedNotice === "outdated",
    loadUi: (noticePlace) => {
      if (!this.state.isPersonWaiting) this.setState({ noticePlace });
      this.loadUi();
    },
    useMemex: (...use) => this.useMemex(...use),
    onToolbarChange: (isToolbarShown) => {
      const { state } = this;
      if (isToolbarShown !== state.isToolbarShown || state.isToolbarBroken) {
        // Without selected text, "Try again" has nothing to show a toolbar for.
        this.setState({ isToolbarShown, isToolbarBroken: false });
      }
    },
    onToolbarFailure: (noticePlace) =>
      this.setState({ isToolbarBroken: true, noticePlace }),
  });
  private pageStatus: Promise<PageStandbyStatus | null> | null = null;
  private pageContentId: string | null = null;
  // Undefined until an account event or a page status arrives. A missing profile gives null.
  private userId: string | null | undefined;
  private pageUrl = "";
  private lastKeyDown: KeyboardEvent | null = null;
  private pageInput: ReturnType<typeof followStandbyPageInput> | null = null;
  private disconnect: (() => void) | null = null;
  private boundShortcuts: UserSettings | undefined;
  private areShortcutsAllowed = false;
  private closedNotice: "outdated" | "load-error" | null = null;
  private retryCount = 0;

  constructor(deps: InPageStandbyDeps) {
    super(deps, {
      settings: null,
      isPageUnsaved: false,
      loadUiState: "pristine",
      loadUiError: null,
      isPersonWaiting: false,
      noticePlace: "corner",
      isOutdated: false,
      isToolbarShown: false,
      isToolbarBroken: false,
      isUiReady: false,
    });
  }

  initialize(): Promise<void> {
    this.open();
    this.statusOwner = new AbortController();
    this.selection.restart();
    this.connect();
    this.pageInput = followStandbyPageInput({
      pageWindow: this.deps.pageWindow,
      onKey: this.handleKey,
      onSelectStart: this.selection.prepare,
      onSelection: this.selection.follow,
      onSelectionEnd: this.selection.end,
      onAddressChange: () => this.checkPage(),
      onReturnToPage: () => this.readPlan(),
    });
    this.registerCleanup(this.pageInput.stop);
    this.registerCleanup(() => this.disconnect?.());
    this.registerCleanup(() => void this.selection.removeToolbar());
    this.registerCleanup(() => {
      this.deps.channel.stop();
      // The in-page UI owns them after it took over.
      if (this.state.isUiReady) return;
      this.statusOwner.abort();
      void this.deps.keyboardShortcuts.cleanup();
    });
    this.checkPage();
    return this.deps.keyboardShortcuts.initialize();
  }

  /** The person pressed the corner button, or rests the pointer on it. */
  openActions = ({ byPointer = false } = {}): void => {
    const { retryCount } = this;
    this.useMemex("trigger", (events) => {
      // The pointer left the button for "Try again", so it cannot rest there.
      const isWanted =
        this.retryCount > retryCount || this.deps.trigger.isPointerThere();
      if (byPointer && !isWanted) return;
      events.emitDetached({ type: "sidebarOpen", mode: "ribbon" });
    });
  };

  /** The person brought the corner button up, or starts to press it. */
  prepareUi = (): void => {
    // The pointer is in the corner when it closes a notice there.
    if (this.closedNotice) return;
    if (this.state.loadUiState === "pristine") this.loadUi();
  };

  retry = (): void => {
    if (this.state.isToolbarBroken && this.state.loadUiState !== "error") {
      this.setState({ isToolbarBroken: false });
      this.selection.retry();
      return;
    }
    this.retryCount += 1;
    const { noticePlace } = this.state;
    this.setState({
      // The load that failed can be one that nobody waited for.
      isPersonWaiting: true,
      // The button hides when the pointer leaves it for the notice.
      noticePlace: noticePlace === "trigger" ? "corner" : noticePlace,
    });
    this.loadUi();
  };

  closeNotice = (): void => {
    this.closedNotice = this.state.isOutdated ? "outdated" : "load-error";
    this.actions.clear();
    this.setState({
      isOutdated: false,
      isToolbarBroken: false,
      isPersonWaiting: false,
      // A second start of the UI would remove the standby.
      loadUiState: this.isLoadingUi() ? this.state.loadUiState : "pristine",
      loadUiError: null,
    });
  };

  private connect(): void {
    const { background, channel } = this.deps;
    const answers: StandbyAnswers = {
      auth: { setCurrentUserEntitlements: async () => undefined },
      lifecycle: {
        checkLoaded: async () => ({ status: "loaded" }),
        unload: async (options) => {
          if (options.canReinject) this.deps.remove();
          // The in-page UI tells the person about the update when they use it.
          else {
            this.actions.add(() =>
              channel.deliver("lifecycle", "unload", [options]),
            );
          }
          return { status: "unloaded" };
        },
      },
      navigation: { handleUrlChanged: async () => this.checkPage() },
    };
    channel.serve({
      answers,
      uiCalls: STANDBY_UI_CALLS,
      callUi: (deliver) =>
        this.useMemex("corner", deliver, { keepsSelection: true }),
    });
    const stops = [
      background.listen("auth", (event) => {
        if (event.type !== "authStateChanged") return;
        const previous = this.userId;
        this.userId = event.user?.id ?? null;
        if (previous === undefined || previous === this.userId) {
          this.readPlan();
        } else {
          this.checkPage({ again: true });
        }
      }),
      background.listen("settings", (event) => {
        if (event.type === "uninstall") this.deps.remove();
        else this.readPlan();
      }),
      background.listen("pageInteractions", (event) => {
        if (
          (event.type === "entityCreated" || event.type === "entityUpdated") &&
          this.pageContentId !== null &&
          event.entity.external_id === this.pageContentId
        ) {
          // Saved from somewhere else, so the status that was read is old.
          this.pageStatus = null;
          this.loadUi();
        }
      }),
    ];
    this.disconnect = () => {
      for (const stop of stops) stop();
    };
  }

  /** Decides for the open page, once for each address. */
  private checkPage({ again = false } = {}): void {
    const { isBrowserPdf, pageWindow } = this.deps;
    const url = pageWindow.location.href;
    if (this.isLoadingUi() || (url === this.pageUrl && !again)) return;
    // Nobody answers after an update, and the person hears of it at a use.
    if (!this.deps.isExtensionConnected()) return;
    this.pageUrl = url;
    this.pageContentId = null;
    this.setState({ isPageUnsaved: false });
    if (!isBrowserPdf && pageNeedsUi(pageWindow)) {
      this.loadUi();
      return;
    }
    this.readPlan();
    // The status is for the corner button, which a PDF does not get.
    if (!isBrowserPdf) this.readStatus(url);
  }

  private readPlan(): void {
    if (this.isLoadingUi() || !this.deps.isExtensionConnected()) return;
    const signal = this.planRequest.start();
    const { background, pageWindow } = this.deps;
    background.readPagePlan(pageWindow.location.href, signal).then(
      (plan) => {
        if (!signal.aborted) this.applyPlan(plan);
      },
      // The in-page UI reports and shows what fails.
      () => {
        if (!signal.aborted) this.loadUi();
      },
    );
  }

  private applyPlan(plan: PageStandbyPlan): void {
    if (plan.kind === "load-ui") {
      this.loadUi();
      return;
    }
    const settings = plan.kind === "standby" ? plan.settings : null;
    const isFirstPlan = !this.state.settings;
    this.setState({ settings });
    if (!settings?.opensOnSelection) this.selection.end();
    this.bindShortcuts();
    // No event follows for text that was selected before the settings.
    const range = isFirstPlan && getSelectedPageText(this.deps.pageWindow);
    if (range) {
      this.selection.follow(range, {
        hasChanged: false,
        isPointerDown: this.pageInput?.isPointerDown() === true,
      });
    }
  }

  private readStatus(url: string): void {
    const firstRead = this.userId === undefined;
    const signal = this.statusRequest.start();
    const { background } = this.deps;
    // An in-page UI that starts before the answer waits for the same read.
    this.pageStatus = background.readPageStatus(url, signal);
    this.pageStatus.then(
      (read) => {
        if (signal.aborted) return;
        if (!read) {
          this.loadUi();
          return;
        }
        const {
          userId,
          externalId,
          status: { unsaved },
        } = read;
        // A sign-in can arrive while the first read is in flight. Only a
        // different account needs another read.
        if (firstRead && this.userId !== undefined && this.userId !== userId) {
          this.checkPage({ again: true });
          return;
        }
        this.userId = userId;
        this.pageContentId = externalId;
        if (unsaved) this.setState({ isPageUnsaved: true });
        else this.loadUi();
      },
      // The in-page UI takes over the failed status and tells the person.
      () => {
        if (!signal.aborted) this.loadUi();
      },
    );
    // An old number on the icon is no reason to load the UI.
    background.clearBadge(signal).catch(() => undefined);
  }

  private isLoadingUi(): boolean {
    return this.state.isUiReady || this.state.loadUiState === "running";
  }

  private bindShortcuts(): void {
    const { settings } = this.state;
    const { keyboardShortcuts, pageWindow } = this.deps;
    if (!settings) {
      this.unbindShortcuts();
      return;
    }
    // The bindings read only the shortcuts of the settings.
    const nextState = { shortcuts: settings.shortcuts } as UserSettings;
    this.areShortcutsAllowed = this.deps.shortcutBindings.rebind({
      deps: {
        browserLocation: { getCurrentUrl: () => pageWindow.location.href },
        isPageReadyForStorageOps: () => true,
        keyboardShortcuts,
        events: { emitDetached: this.handleShortcut },
      },
      prevState: this.boundShortcuts,
      prevShortcutsAllowed: this.areShortcutsAllowed,
      nextState,
      getSettings: () => this.boundShortcuts,
    });
    this.boundShortcuts = nextState;
  }

  private unbindShortcuts(): void {
    if (this.areShortcutsAllowed) {
      this.deps.shortcutBindings.unbind(
        this.deps.keyboardShortcuts,
        this.boundShortcuts,
      );
    }
    this.boundShortcuts = undefined;
    this.areShortcutsAllowed = false;
  }

  private handleShortcut = (event: ExtUIEvent): void => {
    const isForToolbar =
      event.type === "shortcutTriggered" &&
      TOOLBAR_SHORTCUTS.includes(event.shortcutId);
    if (isForToolbar && this.selection.uiEvents) {
      this.selection.uiEvents.emitDetached(event);
      return;
    }
    // The UI tells a second press with the modifier still down from a new one.
    if (!this.isLoadingUi() && this.lastKeyDown) this.addKey(this.lastKeyDown);
    const selection = getLiveTextSelectionRange(this.deps.pageWindow);
    this.useMemex(
      selection?.getBoundingClientRect() ?? "corner",
      (events) => events.emitDetached(event),
      { keepsSelection: true, onlyOnThisPage: true, isForToolbar },
    );
  };

  private handleKey = (event: KeyboardEvent): void => {
    if (event.type === "keydown") {
      this.lastKeyDown = event;
      if (event.key === "Escape") this.selection.dismiss(event);
    }
    if (this.isLoadingUi() && isModifierInput(event)) this.addKey(event);
  };

  private addKey(event: KeyboardEvent): void {
    if (this.selection.uiEvents) return;
    this.actions.add(
      (events) =>
        events.emitDetached({ type: "standbyInputReplayed", key: event }),
      { isForToolbar: true },
    );
  }

  private useMemex(
    noticePlace: StandbyNoticePlace,
    replay: (events: EventEmitter<ExtUIEvent>) => void,
    options?: ActionOptions,
  ): void {
    if (!this.state.isPersonWaiting) {
      this.setState({ isPersonWaiting: true, noticePlace });
    }
    this.actions.add(replay, options);
    this.loadUi();
  }

  private loadUi(): void {
    if (this.isLoadingUi()) return;
    if (!this.deps.isExtensionConnected()) {
      this.setState({ isOutdated: true });
      return;
    }
    this.runLoadUi(() => this.startUi());
  }

  private async startUi(): Promise<void> {
    const { deps, signal } = this;
    const shortcuts = new HeldKeyboardShortcuts(deps.keyboardShortcuts);
    try {
      await deps.startUi({
        runtimeEvents: deps.channel.uiEvents,
        keyboardShortcuts: shortcuts,
        takePageStatus: this.takePageStatus,
        trigger: deps.trigger,
        handleToolbarReady: (events, isOpenPage) => {
          if (signal.aborted) return;
          this.selection.handOver(events, isOpenPage);
          this.setState({ isToolbarBroken: false });
          // The toolbar is what this person waited for.
          if (!this.actions.hasPending()) {
            this.setState({ isPersonWaiting: false });
          }
        },
        handleToolbarShown: () =>
          signal.aborted ? null : this.selection.removeToolbar(),
        handleUiReady: (events, isOpenPage) => {
          if (!signal.aborted) this.handOver(events, isOpenPage, shortcuts);
        },
      });
      // Somebody stopped the UI while it started.
      if (!signal.aborted && !this.state.isUiReady) deps.remove();
    } catch (error) {
      if (!signal.aborted) {
        if (this.selection.takeBack()) this.setState({ isPersonWaiting: true });
        this.pageStatus = null;
      }
      throw error;
    }
  }

  private takePageStatus: InPageStandbyHandoff["takePageStatus"] = async ({
    userId,
    externalId,
    signal,
  }) => {
    const { pageStatus } = this;
    this.pageStatus = null;
    const cancel = () => this.statusRequest.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const read = await pageStatus;
      return read?.userId === userId && read.externalId === externalId
        ? read.status
        : undefined;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  };

  private handOver(
    events: EventEmitter<ExtUIEvent>,
    isOpenPage: IsOpenPage,
    shortcuts: HeldKeyboardShortcuts,
  ): void {
    if (this.state.isUiReady) return;
    this.disconnect?.();
    this.disconnect = null;
    this.pageInput?.stop();
    this.unbindShortcuts();
    this.deps.channel.release();
    shortcuts.release();
    // The UI can start without a toolbar that was ready before.
    this.selection.handOver(events, isOpenPage);
    this.actions.replay(events, isOpenPage);
    this.selection.removeToolbar();
    this.setState({ isUiReady: true });
  }
}

const TOOLBAR_SHORTCUTS: readonly string[] = [
  "createHighlight",
  "createAnnotation",
];
