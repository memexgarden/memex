import type { ComponentType } from "react";
import { Effect } from "effect";
import { Logic, type TaskState } from "@app/common/features/core/logic/logic";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { useUIContext } from "@/features/core/live/ui/context-provider";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { useLogic } from "@/features/core/logic/use-logic";
import type {
  TakeHeldVideoMenuUse,
  TakeVideoMenuRequests,
} from "./hold-video-menu-requests";
import type { VideoActionMenuRequestedEvent } from "./video-action-menu-logic";

type LoadedMenu = ComponentType<{
  takeEarlyRequests: TakeVideoMenuRequests;
}>;

interface LazyVideoActionMenuState {
  Menu: LoadedMenu | null;
  loadState: TaskState;
  loadError: string | null;
}

interface LazyVideoActionMenuDeps {
  events: EventEmitter<ExtUIEvent>;
  loadMenu: () => Promise<LoadedMenu>;
  takeHeldUse: TakeHeldVideoMenuUse | undefined;
  errorHandling: BackgroundModuleRemoteInterfaces["errorHandling"];
}

const loadVideoActionMenu = async (): Promise<LoadedMenu> =>
  (await import("./index")).VideoActionMenu;

class LazyVideoActionMenuLogic extends Logic<
  LazyVideoActionMenuDeps,
  LazyVideoActionMenuState
> {
  private requests: VideoActionMenuRequestedEvent[] = [];
  private stopListening?: () => void;

  constructor(deps: LazyVideoActionMenuDeps) {
    super({
      deps,
      initialState: { Menu: null, loadState: "pristine", loadError: null },
    });
  }

  protected async onInitialize(): Promise<void> {
    if (this.state.Menu) return;
    const held = this.deps.takeHeldUse?.();
    this.requests = held?.requests ?? [];
    this.stopListening = this.listen(this.deps.events, (event) => {
      if (event.type === "sidebarPreloadRequested") void this.loadMenu();
      if (event.type !== "videoActionMenuRequested") return;
      this.requests.push(event);
      void this.loadMenu();
    });
    if (this.requests.length > 0 || held?.isPersonNear) void this.loadMenu();
  }

  /**
   * The menu calls it in the same turn in which it starts to listen, so each
   * request reaches it once.
   */
  takeEarlyRequests = (): VideoActionMenuRequestedEvent[] => {
    this.stopListening?.();
    const { requests } = this;
    this.requests = [];
    return requests;
  };

  private async loadMenu(): Promise<void> {
    if (this.state.Menu) return;
    const { signal } = this;
    await this.executeTask("load", () =>
      Effect.tryPromise({
        try: () => this.deps.loadMenu(),
        catch: (error) => error,
      }).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (signal.aborted) return;
            this.deps.errorHandling.events.emitDetached({
              type: "captureError",
              error,
              options: { context: "video-action-menu:load", errorClass: "red" },
            });
            // The next tap tries again, and an old one would close its menu.
            this.requests = [];
          }),
        ),
        Effect.andThen((Menu) => Effect.sync(() => this.setState({ Menu }))),
      ),
    );
  }
}

/**
 * Loads the menu with its overlay code when the pointer rests on a part of
 * Memex, or at the first tap on a video button. It keeps every tap until the
 * menu listens, because a second one on the same button closes the menu.
 */
export function LazyVideoActionMenu({
  loadMenu = loadVideoActionMenu,
  takeHeldUse,
}: {
  loadMenu?: () => Promise<LoadedMenu>;
  /** The use from before this component, when a runtime can have some. */
  takeHeldUse?: TakeHeldVideoMenuUse;
}) {
  const {
    events,
    bgModules: { errorHandling },
  } = useUIContext();
  const { logic, state } = useLogic({
    LogicClass: LazyVideoActionMenuLogic,
    deps: { events, loadMenu, takeHeldUse, errorHandling },
  });
  const { Menu } = state;
  return Menu ? <Menu takeEarlyRequests={logic.takeEarlyRequests} /> : null;
}
