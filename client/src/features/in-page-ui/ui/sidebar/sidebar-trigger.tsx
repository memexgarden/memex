import type { StandbyTriggerHandoff } from "../../types";
import type { SidebarCurrentPageNotesState } from "./sidebar-current-page-notes-logic";
import type { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { useLogic } from "@/features/core/logic/use-logic";
import { SidebarTriggerLogic } from "./sidebar-trigger-logic";
import { Button } from "@/features/core/ui/coss/button";
import { cn } from "@/features/core/ui/coss/lib/utils";
import Icon from "@/features/core/ui/components/icon";
import {
  CommentIcon,
  HashIcon,
  HeartIcon,
  UsersIcon,
} from "@/features/icons/ui";

export function SidebarTrigger({
  events,
  triggerPosition,
  triggerSize,
  openActionRibbon,
  notes,
  tagCount,
  tagsCountLabel,
  isPageSaved,
  standbyTrigger,
}: {
  events: EventEmitter<ExtUIEvent>;
  triggerPosition: "top" | "bottom";
  triggerSize: "small" | "medium" | "large";
  openActionRibbon: () => void;
  notes: SidebarCurrentPageNotesState;
  tagCount: number;
  tagsCountLabel: string;
  isPageSaved: boolean;
  standbyTrigger?: StandbyTriggerHandoff;
}) {
  const { logic, state } = useLogic({
    LogicClass: SidebarTriggerLogic,
    deps: {},
    inputs: {
      position: triggerPosition,
      isPageSaved,
      noteCount: notes.noteCount,
      standbyTrigger,
      onPointerNear: () =>
        events.emitDetached({ type: "sidebarPreloadRequested" }),
    },
  });
  const { releaseStandby } = logic;
  if (notes.pending && !isPageSaved) return null;
  const { personalLabel, sharedLabel } = notes;
  const hasTags = tagCount > 0;
  const tagsDescription = hasTags ? `Tags (${tagCount})` : undefined;
  const countsDescription = [notes.notesDescription, tagsDescription]
    .filter(Boolean)
    .join(", ");
  const hasCounts = notes.noteCount > 0 || hasTags;
  return (
    <div
      ref={releaseStandby}
      className={cn(
        "fixed right-2 z-1001 motion-safe:transition motion-safe:duration-200 motion-safe:ease-out",
        triggerPosition === "top"
          ? "top-2 origin-bottom-right"
          : "bottom-2 origin-top-right",
        state.visible
          ? cn(
              "pointer-events-auto",
              !state.replacesStandby &&
                "motion-safe:starting:translate-x-4 motion-safe:starting:opacity-0",
            )
          : "pointer-events-none opacity-0 motion-safe:translate-x-4 focus-within:pointer-events-auto motion-safe:focus-within:translate-x-0 focus-within:opacity-100",
        !state.visible &&
          (triggerPosition === "top"
            ? "motion-safe:rotate-12 motion-safe:focus-within:rotate-0"
            : "motion-safe:-rotate-12 motion-safe:focus-within:rotate-0"),
      )}
    >
      <div
        className={cn(
          "relative flex rounded-full border bg-popover text-popover-foreground shadow-sm motion-safe:transition-transform motion-safe:duration-200",
          // White alone disappears on white pages, and the tint alone is see-through.
          "not-dark:before:absolute not-dark:before:inset-0 not-dark:before:rounded-full not-dark:before:bg-input",
          state.visible
            ? cn(
                "motion-safe:delay-75 motion-safe:ease-in-out",
                !state.replacesStandby && "motion-safe:starting:-translate-x-1",
              )
            : "motion-safe:-translate-x-1 motion-safe:ease-out motion-safe:focus-within:translate-x-0",
        )}
      >
        <Button
          aria-label="Open Memex actions"
          aria-description={
            countsDescription || (isPageSaved ? "Saved" : "Not saved")
          }
          onClick={openActionRibbon}
          onMouseEnter={openActionRibbon}
          variant="ghost"
          size={
            hasCounts
              ? triggerSize === "small"
                ? "sm"
                : triggerSize === "large"
                  ? "lg"
                  : "default"
              : triggerSize === "small"
                ? "icon-sm"
                : triggerSize === "large"
                  ? "icon-lg"
                  : "icon"
          }
        >
          {hasCounts ? (
            <span className="inline-flex items-center tabular-nums">
              {sharedLabel && (
                <span
                  role="img"
                  aria-label={notes.sharedDescription}
                  className="inline-flex max-w-20 items-center overflow-hidden motion-safe:transition-all motion-safe:duration-300 motion-safe:ease-in-out motion-safe:starting:max-w-0 motion-safe:starting:opacity-0"
                >
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center pl-0.5",
                      (personalLabel || hasTags) &&
                        "mr-2.5 h-4 border-r pr-2.5",
                    )}
                  >
                    <UsersIcon />
                    <span className="ml-1.5">{sharedLabel}</span>
                  </span>
                </span>
              )}
              {personalLabel && (
                <span
                  role="img"
                  aria-label={notes.personalDescription}
                  className={cn(
                    "inline-flex items-center pl-0.5",
                    hasTags && "mr-2.5 h-4 border-r pr-2.5",
                  )}
                >
                  <CommentIcon />
                  <span className="ml-1.5">{personalLabel}</span>
                </span>
              )}
              {hasTags && (
                <span
                  role="img"
                  aria-label={tagsDescription}
                  className="inline-flex items-center pl-0.5"
                >
                  <HashIcon />
                  <span className="ml-1.5">{tagsCountLabel}</span>
                </span>
              )}
            </span>
          ) : (
            <span className="absolute inset-0 flex items-center justify-center">
              {isPageSaved ? (
                <HeartIcon
                  size={
                    triggerSize === "small"
                      ? 16
                      : triggerSize === "large"
                        ? 20
                        : 18
                  }
                  className="shrink-0"
                  fill="currentColor"
                />
              ) : (
                <Icon
                  icon="memexLogo"
                  size={
                    triggerSize === "small"
                      ? 16
                      : triggerSize === "large"
                        ? 20
                        : 18
                  }
                />
              )}
            </span>
          )}
        </Button>
      </div>
    </div>
  );
}
