import { Cause, Effect, Exit } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { cacheRead, runCacheRead } from "@/features/core/utils/cache-read";
import { waitForNextPaint } from "@/features/core/utils/wait-for-next-paint";
import type { TagPickerLogicProps } from "../ui/tag-picker-logic-types";
import { handleDragEnd } from "./tag-picker-drag-operations";
import {
  expandFoldersForSelectedItems,
  hydrateMissingContextualTagEntities,
  hydratePickerPreferences,
  loadViews,
  refreshTree,
} from "./tag-picker-load-operations";
import { removeMobileDragListeners } from "./tag-picker-mobile-drag-operations";
import type { TagPickerOperationContext } from "./tag-picker-operation-context";
import { loadServerTags, setQuery } from "./tag-picker-search-operations";

type TagPickerLifecycleOperationsDeps = Pick<
  TagPickerOperationContext,
  | "deps"
  | "runtime"
  | "getSignal"
  | "getState"
  | "setState"
  | "getInputs"
  | "getSnapshot"
  | "saveInOrder"
  | "executeTask"
>;

/** The first loads of the picker: preferences, tags and views together. A failed load does not stop the others. */
export function loadInitialPickerData(
  ctx: TagPickerLifecycleOperationsDeps,
): Promise<void> {
  const signal = ctx.getSignal();
  return runBoundaryEffect(
    Effect.gen(function* () {
      const loads = yield* Effect.all(
        [
          cacheRead(() => hydratePickerPreferences(ctx)).pipe(
            Effect.andThen(hydrateMissingContextualTagEntities(ctx)),
            Effect.exit,
          ),
          Effect.exit(cacheRead(() => refreshTree(ctx, { force: false }))),
          Effect.exit(cacheRead(() => loadViews(ctx))),
        ],
        { concurrency: "unbounded" },
      );
      if (signal.aborted) return;
      const failed = loads.find(Exit.isFailure);
      if (failed) {
        ctx.deps.services.logger.error("Failed to initialize tag picker", {
          error: Cause.squash(failed.cause),
        });
      }
      expandFoldersForSelectedItems(ctx);
    }),
  );
}

export function cleanupTagPicker(ctx: TagPickerLifecycleOperationsDeps): void {
  ctx.runtime.isTypedSearchScheduled = false;
  if (ctx.runtime.pendingServerTagSearchTimeout != null) {
    clearTimeout(ctx.runtime.pendingServerTagSearchTimeout);
    ctx.runtime.pendingServerTagSearchTimeout = null;
  }
  ctx.runtime.loadMoreIntersectionObserver?.disconnect();
  ctx.runtime.loadMoreIntersectionObserver = null;
  ctx.runtime.loadMoreSentinelElement = null;
  ctx.getInputs().onSearchHandleChange?.(null);
  removeMobileDragListeners(ctx);
  ctx.runtime.mobileDragState = null;
  handleDragEnd(ctx);
}

/**
 * Brings a picker that stayed mounted while it was hidden up to date: a tag can
 * be new or changed since. The known list stays on screen during the read,
 * which starts after the frame that shows the picker.
 */
function refreshShownPicker(ctx: TagPickerLifecycleOperationsDeps): void {
  const signal = ctx.getSignal();
  if (ctx.getState().frozenListOrder != null)
    ctx.setState({ frozenListOrder: null });
  void runBoundaryEffect(
    Effect.gen(function* () {
      yield* Effect.promise(() => waitForNextPaint(signal));
      if (signal.aborted) return;
      if (ctx.getState().loadState === "running") {
        // The running read can be older than a tag change, so this replaces it.
        yield* loadServerTags(ctx, {
          query: ctx.getState().query.trim(),
          append: false,
        });
      } else {
        yield* cacheRead(() => refreshTree(ctx, { force: false }));
      }
      // The loads report their own failures and show them in the picker.
    }).pipe(Effect.ignore),
  );
}

export function applyPickerInputsChange(
  ctx: TagPickerLifecycleOperationsDeps,
  previous: TagPickerLogicProps,
): void {
  const inputs = ctx.getInputs();
  if (previous.isShown === false && inputs.isShown === true) {
    refreshShownPicker(ctx);
  }
  if (
    previous.query !== inputs.query &&
    inputs.query !== undefined &&
    inputs.query !== ctx.getState().query
  ) {
    setQuery(ctx, inputs.query);
  }
  if (
    previous.initialQuery !== inputs.initialQuery &&
    inputs.initialQuery !== undefined
  ) {
    setQuery(ctx, inputs.initialQuery);
  }
  if (
    previous.selectedTagIds !== inputs.selectedTagIds ||
    previous.selectedViewId !== inputs.selectedViewId
  ) {
    expandFoldersForSelectedItems(ctx);
    void runCacheRead(hydrateMissingContextualTagEntities(ctx));
  }
}
