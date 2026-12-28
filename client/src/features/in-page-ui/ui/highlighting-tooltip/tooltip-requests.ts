import { isOnboardingMemexWikipediaUrl } from "@app/common/features/core/utils/onboarding/onboarding-tutorial-urls";
import type { OnboardingSubstepId } from "@app/common/features/onboarding/types";
import { resolveCurrentContentEntity } from "./contracts";
import type {
  AskAISource,
  HighlightingTooltipCore,
  TooltipTarget,
} from "./tooltip-core";
import { getLiveTextSelectionRange } from "../../utils/live-text-selection";
import { closeUsedSelection } from "./tooltip-visibility";

type RequestContext = Pick<HighlightingTooltipCore, "deps" | "getInputs">;

function completeOnboardingSubstepOnWikipedia(
  ctx: RequestContext,
  substepId: OnboardingSubstepId,
): void {
  const currentContentEntity = resolveCurrentContentEntity(
    ctx.deps.globalLogic.state,
  );
  const onboardingUrl =
    ctx.deps.globalLogic.plugins.onboarding.state.currentUrl ??
    currentContentEntity?.url ??
    (typeof window !== "undefined" ? window.location.href : "");

  if (!isOnboardingMemexWikipediaUrl(onboardingUrl)) {
    return;
  }

  ctx.getInputs().events.emitDetached({
    type: "onboarding_completeSubsteps",
    substepIds: [substepId],
  });
}

/** Completes the onboarding step for a web highlight on the onboarding page. */
export function maybeCompleteOnboardingWebHighlight(ctx: RequestContext): void {
  completeOnboardingSubstepOnWikipedia(ctx, "annotation-web-highlight");
}

/** Completes the onboarding step for Ask AI from the tooltip on the onboarding page. */
export function maybeCompleteOnboardingWebAskAIFromTooltip(
  ctx: RequestContext,
  source: AskAISource | undefined,
): void {
  if (source !== "highlight-tooltip") {
    return;
  }

  completeOnboardingSubstepOnWikipedia(ctx, "ask-ai-about-sections-web");
}

/** Asks the editors to add a reference to the selector. */
export function requestSelectorReferenceAdd(
  ctx: Pick<HighlightingTooltipCore, "getInputs">,
  params: {
    selectorId: string;
    routing: "new-note" | "last-active-editor";
  },
): void {
  ctx.getInputs().events.emitDetached({
    type: "selectorReferenceAddRequested",
    selectorId: params.selectorId,
    routing: params.routing,
  });
}

/**
 * Opens the search in the sidebar, with the selected text as the query, or the
 * text of a press that had to wait.
 */
export function openSidebarSearch(
  ctx: Pick<
    HighlightingTooltipCore,
    "getState" | "setState" | "getInputs" | "getOwnerWindow"
  >,
  target: TooltipTarget | null,
): void {
  const range =
    (target ? target.range : getLiveTextSelectionRange(ctx.getOwnerWindow())) ??
    ctx.getState().selectionRange;

  if (!range || range.collapsed) {
    ctx.getInputs().events.emitDetached({
      type: "sidebarOpen",
      tab: "search",
    });
    return;
  }

  const selectedText = range.toString().trim();
  closeUsedSelection(ctx, range);

  ctx.getInputs().events.emitDetached({
    type: "sidebarOpen",
    tab: "search",
    searchQuery: selectedText,
  });
}
