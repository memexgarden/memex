import { Effect } from "effect";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import type {
  ExtUIEvent,
  SidebarPreloadTarget,
} from "@/features/core/live/ui/types";
import type { StandbyTriggerHandoff } from "../../types";
import { upgradeUICapabilities } from "./load-full-sidebar";
import type { preloadSidebar } from "../preload-sidebar";
import {
  createSidebarRequest,
  isImageDrag,
  isSidebarRequest,
  type SidebarRequest,
} from "./sidebar-requests";
import { getSidebarRequestTarget } from "./sidebar-request-target";
import type { FullSidebar, InPageSidebarProps } from "./types";

const OPEN_RIBBON: ExtUIEvent = { type: "sidebarOpen", mode: "ribbon" };

interface LazySidebarShellInputs extends Pick<
  InPageSidebarProps,
  | "onFullCapabilitiesLoaded"
  | "onSidebarReady"
  | "standbyTrigger"
  | "uiCapabilities"
> {
  loadSidebar: () => Promise<FullSidebar>;
  preloadSidebar: typeof preloadSidebar;
  /** The load state of the account and the page. */
  loadState: TaskState;
  /** The page shows a part of the sidebar without a request for it. */
  needsSidebar: boolean;
}

interface LazySidebarShellDeps {
  bgModules: Pick<InPageSidebarProps["bgModules"], "errorHandling">;
  events: EventEmitter<ExtUIEvent>;
  globalLogic: Pick<InPageSidebarProps["globalLogic"], "setUiCapabilities">;
  initialInputs: LazySidebarShellInputs;
}

interface LazySidebarShellState {
  sidebar: FullSidebar | null;
  loadState: TaskState;
  loadError: string | null;
}

/**
 * Stands in for the sidebar until a person or the page needs it. It listens
 * from the start, so it keeps the requests that come before the sidebar does.
 */
export class LazySidebarShellLogic extends Logic<
  LazySidebarShellDeps,
  LazySidebarShellState
> {
  private requests: SidebarRequest[] = [];
  private isTriggerPressed = false;
  private stopListening?: () => void;

  /** The button of the sidebar takes the place of the button that shows now. */
  readonly triggerHandoff: StandbyTriggerHandoff = {
    isRevealed: () =>
      this.isRibbonRequested() ||
      this.currentInputs.standbyTrigger?.isRevealed() === true,
    release: () =>
      this.currentInputs.standbyTrigger?.release() ?? {
        hasFocus: false,
        isSpaceDown: false,
      },
  };

  constructor(deps: LazySidebarShellDeps) {
    super({
      deps,
      initialState: { sidebar: null, loadState: "pristine", loadError: null },
    });
  }

  protected async onInitialize(): Promise<void> {
    // Also after the sidebar loads, because its views load later.
    this.listen(this.deps.events, this.handlePreloadRequest);
    if (this.state.sidebar) return;
    this.stopListening = this.listen(this.deps.events, this.handleEvent);
    document.addEventListener("dragstart", this.handleDragStart, {
      capture: true,
      signal: this.signal,
    });
    if (this.currentInputs.needsSidebar) void this.loadSidebar();
    this.currentInputs.onSidebarReady?.();
  }

  protected onInputsChange(previous: LazySidebarShellInputs): void {
    const { loadState, needsSidebar, onSidebarReady } = this.currentInputs;
    if (needsSidebar && !previous.needsSidebar) void this.loadSidebar();
    if (loadState === previous.loadState || this.state.sidebar) return;
    // Like the sidebar, it drops the requests of the account that leaves, and
    // tells when it listens again.
    if (loadState === "running") this.requests = [];
    if (loadState === "success") onSidebarReady?.();
  }

  private handleEvent = (event: ExtUIEvent): void => {
    const { loadState } = this.currentInputs;
    if (loadState === "running" || loadState === "error") return;
    if (isSidebarRequest(event, this.deps.events)) this.request(event);
  };

  private handlePreloadRequest = (event: ExtUIEvent): void => {
    if (event.type === "sidebarPreloadRequested") {
      this.preload(event.target);
      return;
    }
    // The view that a request opens loads beside the sidebar, not after it.
    const target = isSidebarRequest(event, this.deps.events)
      ? getSidebarRequestTarget(event)
      : undefined;
    if (target != null) this.preload(target);
  };

  private preload(target: SidebarPreloadTarget | undefined): void {
    this.currentInputs.preloadSidebar(
      this.deps.bgModules.errorHandling,
      target,
    );
  }

  private handleDragStart = (event: DragEvent): void => {
    if (isImageDrag(event)) void this.loadSidebar();
  };

  private request(event: ExtUIEvent): void {
    this.requests.push(createSidebarRequest(event));
    void this.loadSidebar();
  }

  private isRibbonRequested(): boolean {
    return this.requests.some(({ event }) => event === OPEN_RIBBON);
  }

  /** The pointer came to the button, or a person pressed it. */
  openActionRibbon = (): void => {
    if (!this.isRibbonRequested()) this.request(OPEN_RIBBON);
  };

  handleTriggerPress = (): void => {
    this.isTriggerPressed = true;
  };

  /**
   * The actions close when the pointer leaves them, so actions that open after
   * the pointer left would stay.
   */
  handleTriggerLeave = (): void => {
    if (this.isTriggerPressed) return;
    this.requests = this.requests.filter(({ event }) => event !== OPEN_RIBBON);
  };

  private async loadSidebar(): Promise<void> {
    if (this.state.sidebar) return;
    await this.executeTask("load", () =>
      Effect.tryPromise({
        try: () => this.currentInputs.loadSidebar(),
        catch: (error) => error,
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => this.handleLoadFailure(error)),
        ),
        Effect.andThen((loaded) => Effect.sync(() => this.showSidebar(loaded))),
      ),
    );
  }

  private showSidebar({ Sidebar, uiCapabilities: full }: FullSidebar): void {
    const uiCapabilities = upgradeUICapabilities(
      this.currentInputs.uiCapabilities,
      full,
    );
    this.deps.globalLogic.setUiCapabilities(uiCapabilities);
    this.currentInputs.onFullCapabilitiesLoaded?.(uiCapabilities);
    this.setState({ sidebar: { Sidebar, uiCapabilities } });
  }

  /** The person tries again, so an old request must not run then too. */
  private handleLoadFailure(error: unknown): void {
    this.requests = [];
    this.isTriggerPressed = false;
    this.deps.bgModules.errorHandling.events.emitDetached({
      type: "captureError",
      error,
      options: { context: "lazy-sidebar-shell:load", errorClass: "red" },
    });
    this.deps.events.emitDetached({
      type: "showError",
      errorCategory: "red",
      message: "Failed to load the Memex sidebar. Try again.",
    });
  }

  /** The sidebar calls it each time it starts to listen. */
  handleLoadedSidebarReady = (): void => {
    this.stopListening?.();
    const requests = this.requests;
    this.requests = [];
    this.currentInputs.onSidebarReady?.();
    // The sidebar calls this in the middle of its start.
    queueMicrotask(() => {
      // Only a cleanup rejects it: `replay` ignores what a listener does.
      runBoundaryEffect(this.replay(requests), { signal: this.signal }).catch(
        () => undefined,
      );
    });
  };

  /**
   * One at a time: a save shows the actions when it ends, and that must not
   * replace the chat or the notes that the person opened after it.
   */
  private replay(requests: SidebarRequest[]): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      for (const { event, isCurrent } of requests) {
        if (!isCurrent()) continue;
        // The listener that fails reports its own error.
        yield* Effect.tryPromise({
          try: () => this.deps.events.emit(event),
          catch: (error) => error,
        }).pipe(Effect.ignore);
      }
    });
  }
}
