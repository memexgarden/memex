import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { reportLazyLoadErrorOnce } from "@/features/core/live/ui/lazy-ui-modules";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { trackAccount } from "@/features/core/utils/track-account";
import { waitForNextPaint } from "@/features/core/utils/wait-for-next-paint";
import { isSameRange } from "../../utils/live-text-selection";
import { getPageAddress } from "../../utils/page-address";
import { lazyTooltipActions } from "./lazy-tooltip-parts";
import type {
  PressOrigin,
  SelectionToolbarAction,
} from "./selection-toolbar-types";
import type { TargetedTooltipActions, TooltipActions } from "./tooltip-actions";
import type { HighlightingTooltipCore, TooltipTarget } from "./tooltip-core";
import { isPageStillLoading } from "./tooltip-page-rules";
import { readTooltipTarget } from "./tooltip-visibility";

/** A part of Memex that a press can need, besides its own code. */
type NeededPart = "page" | "sidebar";

interface PressNeeds {
  /** The button or key action. It shows as pressed while it waits. */
  action?: SelectionToolbarAction;
  parts?: readonly NeededPart[];
  origin?: PressOrigin;
}

interface WaitingPress {
  action: SelectionToolbarAction | undefined;
  target: TooltipTarget;
  /** False after the account changed, which drops the press. */
  isSameAccount(): boolean;
}

type TooltipLoaderContext = Pick<
  HighlightingTooltipCore,
  | "deps"
  | "getState"
  | "setState"
  | "getInputs"
  | "getSignal"
  | "getConnectionSignal"
  | "getOwnerWindow"
> & {
  createActions(
    create: (typeof import("./tooltip-actions"))["createTooltipActions"],
  ): TooltipActions;
  getTooltipContainer(): HTMLElement | null;
};

const LOAD_ERROR = "Memex could not load this.";

/**
 * Loads what is behind the buttons after the toolbar shows. A press that comes
 * earlier, or before Memex knows the account and the page, waits here and runs
 * once.
 */
export function createTooltipLoader(ctx: TooltipLoaderContext) {
  const checks = new Set<() => void>();
  const waitingPresses = new Set<WaitingPress>();
  let actions: TooltipActions | null = null;
  let retryCount = 0;

  const getActions = (): TooltipActions | null => {
    const loaded = lazyTooltipActions.getLoaded();
    if (!actions && loaded) {
      actions = ctx.createActions(loaded.createTooltipActions);
    }
    return actions;
  };

  /** The next call after a failure loads again. */
  const loadTools: Effect.Effect<boolean> = Effect.gen(function* () {
    const signal = ctx.getConnectionSignal();
    const isLoaded = yield* importTools(ctx.deps, ctx.getInputs().loadParts);
    if (isLoaded && !signal.aborted) {
      ctx.setState({ areToolsLoaded: true, toolsError: null });
      showHintsWhenIdle();
    }
    return isLoaded;
  });

  /**
   * A hint wraps its button, which replaces the element. A press or a focus on
   * the old element would be lost, so the hints wait until nobody uses it.
   */
  const showHintsWhenIdle = (): void => {
    const { areHintsShown, areToolsLoaded } = ctx.getState();
    if (areHintsShown || !areToolsLoaded) return;
    const container = ctx.getTooltipContainer();
    if (container && isInUse(container)) return;
    ctx.setState({ areHintsShown: true });
  };

  const isPartReady = (part: NeededPart): boolean =>
    part === "sidebar"
      ? ctx.getInputs().isSidebarReady !== false
      : !isPageStillLoading(ctx.deps.globalLogic.state);

  /** The sidebar does not listen after a failed load of the account. */
  const isSettled = (part: NeededPart): boolean =>
    isPartReady(part) ||
    (part === "sidebar" && ctx.deps.globalLogic.state.loadState === "error");

  /**
   * False when another account signed in between the press on the toolbar of the
   * start script and this one. Ask it only when the page is there: before that,
   * the account can be unknown.
   */
  const isOwnPress = (origin?: PressOrigin): boolean =>
    origin?.userId === undefined ||
    origin.userId === (ctx.deps.globalLogic.state.user?.id ?? null);

  /** The account can still load. */
  const canBeOwnPress = (origin?: PressOrigin): boolean =>
    !ctx.deps.globalLogic.state.user || isOwnPress(origin);

  const until = (isDone: () => boolean): Effect.Effect<void> =>
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          const check = () => {
            if (!isDone()) return;
            checks.delete(check);
            stopFollowingPage();
            resolve();
          };
          checks.add(check);
          const stopFollowingPage = ctx.deps.globalLogic.subscribe(check);
          check();
        }),
    );

  const recheck = (): void => {
    for (const check of checks) check();
  };

  const showWaitingPresses = (): void => {
    ctx.setState({
      waitingActions: [...waitingPresses].flatMap(({ action }) => action ?? []),
    });
  };

  const emit = (event: ExtUIEvent): void => {
    ctx.getInputs().events.emitDetached(event);
  };

  const showFailure = (message: string): void => {
    emit({ type: "showError", errorCategory: "red", message });
  };

  /** Loads the actions, also after "Try again". Null when the person left. */
  const loadActionsForPress = (): Effect.Effect<TooltipActions | null> =>
    Effect.gen(function* () {
      for (;;) {
        const isLoaded = yield* loadTools;
        const loaded = isLoaded ? getActions() : null;
        if (loaded) return loaded;
        const signal = ctx.getConnectionSignal();
        if (signal.aborted || !ctx.getTooltipContainer()) {
          showFailure(`${LOAD_ERROR} Please try again.`);
          return null;
        }
        const failedAt = retryCount;
        ctx.setState({ toolsError: LOAD_ERROR });
        yield* until(
          () =>
            retryCount > failedAt || signal.aborted || !ctx.getState().isOpen,
        );
        ctx.setState({ toolsError: null });
        if (retryCount === failedAt) return null;
      }
    });

  const runWaitingPress = (
    { action, parts = [], origin }: PressNeeds,
    run: (
      actions: TargetedTooltipActions,
      all: TooltipActions,
    ) => Effect.Effect<void, unknown>,
  ): Effect.Effect<void, unknown> =>
    Effect.suspend(() => {
      const readState = () => ctx.deps.globalLogic.state;
      const isSameAccount = trackAccount(readState);
      const press: WaitingPress = {
        action,
        target: readTooltipTarget(ctx, origin?.range),
        isSameAccount: () => isSameAccount() && canBeOwnPress(origin),
      };
      const isWaiting = [...waitingPresses].some(
        (other) =>
          action != null &&
          other.action === action &&
          other.isSameAccount() &&
          other.target.state.clickedSelectorId ===
            press.target.state.clickedSelectorId &&
          isSameRange(other.target.range, press.target.range),
      );
      if (isWaiting) return Effect.void;
      waitingPresses.add(press);
      showWaitingPresses();
      const signal = ctx.getConnectionSignal();
      const address = getPageAddress(ctx.getOwnerWindow());
      // Rule W: a submitted write finishes also after the toolbar is gone. A
      // press for the sidebar ends with it, because nothing would show.
      const isDropped = () =>
        (signal.aborted && parts.includes("sidebar")) ||
        !press.isSameAccount() ||
        address !== getPageAddress(ctx.getOwnerWindow()) ||
        !isTargetOnPage(press.target);
      return Effect.gen(function* () {
        const loaded = yield* loadActionsForPress();
        if (!loaded) return;
        yield* until(() => isDropped() || parts.every(isSettled));
        if (isDropped() || !isOwnPress(origin)) return;
        if (
          !parts.every(isPartReady) ||
          (parts.includes("page") &&
            ctx.deps.globalLogic.state.pageReadyForStorageOps !== true)
        ) {
          showFailure(
            "Memex could not load this page. Please reload the page and try again.",
          );
          return;
        }
        yield* run(loaded.on(press.target), loaded);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            waitingPresses.delete(press);
            showWaitingPresses();
          }),
        ),
      );
    });

  return {
    getActions,
    canBeOwnPress,
    recheck,
    emitToSidebar: (event: ExtUIEvent): void => {
      if (isPartReady("sidebar")) {
        emit(event);
        return;
      }
      const signal = ctx.getConnectionSignal();
      const isSameAccount = trackAccount(() => ctx.deps.globalLogic.state);
      // The mode belongs to the toolbar, which keeps it for the next account.
      const isDropped = () =>
        signal.aborted || (event.type === "sidebarOpen" && !isSameAccount());
      void runBoundaryEffect(
        until(() => isDropped() || isPartReady("sidebar")).pipe(
          Effect.map(() => {
            if (!isDropped()) emit(event);
          }),
        ),
      );
    },
    /**
     * Another toolbar can have loaded everything before. A closed toolbar keeps
     * its state, also of the presses that ended in the meantime.
     */
    connect: (): void => {
      showWaitingPresses();
      if (lazyTooltipActions.getLoaded()) void runBoundaryEffect(loadTools);
    },
    /** For a menu that somebody opened before it was there. */
    loadForMenu: (): Effect.Effect<void> =>
      Effect.asVoid(loadActionsForPress()),
    showHintsWhenIdle,
    retry: (): void => {
      retryCount += 1;
      recheck();
    },
    /** Runs at once when everything is there, and else after it came. */
    run: (
      needs: PressNeeds,
      run: (
        actions: TargetedTooltipActions,
        all: TooltipActions,
      ) => Effect.Effect<void, unknown>,
    ): Effect.Effect<void, unknown> =>
      Effect.suspend(() => {
        const loaded = getActions();
        if (!loaded || !(needs.parts ?? []).every(isPartReady)) {
          return runWaitingPress(needs, run);
        }
        return isOwnPress(needs.origin)
          ? run(loaded.on(null), loaded)
          : Effect.void;
      }),
    /**
     * The small toolbar that came before this one passes on the focus of the
     * keyboard. The actions load after the toolbar shows, and a failed load
     * shows at the next press.
     */
    handleToolbarShown: (toolbar: HTMLElement): void => {
      const focused = ctx.getInputs().onToolbarShown?.();
      if (focused != null) {
        const button = toolbar.querySelectorAll("button")[focused];
        button?.focus();
        // The focus stays where it was, so its ring must not fade in again.
        button?.getAnimations().forEach((transition) => transition.finish());
      }
      if (ctx.getState().areToolsLoaded) return;
      const signal = ctx.getConnectionSignal();
      void runBoundaryEffect(
        Effect.gen(function* () {
          yield* Effect.promise(() => waitForNextPaint(signal));
          if (!signal.aborted) yield* loadTools;
        }),
      );
    },
  };
}

/** Also reports a failure when the toolbar closed in the meantime. */
function importTools(
  deps: HighlightingTooltipCore["deps"],
  loadParts: (() => Promise<unknown>) | undefined,
): Effect.Effect<boolean> {
  return Effect.tryPromise({
    try: () => Promise.all([lazyTooltipActions.load(), loadParts?.()]),
    catch: (error) => error,
  }).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.sync(() => {
        // The presses that wait for the same load get the same error.
        reportLazyLoadErrorOnce(error, () =>
          deps.bgModules.errorHandling.events.emitDetached({
            type: "captureError",
            error,
            options: {
              context: "highlighting-tooltip:load-tools",
              errorClass: "yellow",
            },
          }),
        );
        return false;
      }),
    ),
  );
}

/**
 * Whether a person can be on a button. A touch screen does not tell that a
 * finger is down, so there it counts as in use until the toolbar closes.
 */
function isInUse(toolbar: HTMLElement): boolean {
  const { defaultView } = toolbar.ownerDocument;
  const root = toolbar.getRootNode() as Document | ShadowRoot;
  return (
    !defaultView?.matchMedia("(any-hover: hover)").matches ||
    toolbar.matches(":hover") ||
    toolbar.contains(root.activeElement)
  );
}

/** False after a navigation took the selected text away. */
function isTargetOnPage({ range, state }: TooltipTarget): boolean {
  if (!range || state.clickedSelectorId || state.pendingPdfImageSelectionId) {
    return true;
  }
  return range.startContainer.isConnected && !range.collapsed;
}
