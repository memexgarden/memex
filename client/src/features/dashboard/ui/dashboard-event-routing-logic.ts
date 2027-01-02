import { Effect } from "effect";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type { DashboardDisplayContext } from "../utils/action-bar-layout";
import {
  routeDashboardEventCommands,
  type DashboardEventRouterHandlers,
  type DashboardMentionRequest,
  type EditorCommandRequest,
} from "../utils/event-router";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import type { DashboardInnerProps } from "../types";
import { normalizeDashboardEventWithDiagnostics } from "./dashboard-event-diagnostics";

type RoutedEditorHandler<Request> = (
  request: Request,
  options: { navigationSignal: AbortSignal },
) => void | Promise<void>;

export interface DashboardEventRoutingInputs {
  dashboardContext: DashboardDisplayContext;
  isMobileAppWebView: boolean;
  canConsumeDashboardBack: boolean;
  openRoute: DashboardEventRouterHandlers["openRoute"];
  showNotes: DashboardEventRouterHandlers["showNotes"];
  addMention: RoutedEditorHandler<DashboardMentionRequest>;
  executeEditorCommand: RoutedEditorHandler<EditorCommandRequest>;
  viewNote: DashboardEventRouterHandlers["viewNote"];
  openSearchRoute: () => void;
  handleNotesRouteBack: (params: { openSearch: () => void }) => void;
  deleteNotesForSelector: DashboardEventRouterHandlers["deleteNotesForSelector"];
}

export interface DashboardEventRoutingDeps {
  services: Pick<DashboardInnerProps["services"], "logger">;
  events: DashboardInnerProps["events"];
  initialInputs: DashboardEventRoutingInputs;
}

/**
 * Routes dashboard events to the dashboard and tells the host page whether the
 * dashboard is ready and can handle a back gesture.
 */
export class DashboardEventRoutingLogic extends Logic<
  DashboardEventRoutingDeps,
  Record<string, never>
> {
  constructor(deps: DashboardEventRoutingDeps) {
    super({ deps, initialState: {} });
  }

  protected async onInitialize(): Promise<void> {
    this.listen(this.deps.events, (event) => this.routeEvent(event));
    this.emitBackState();
    this.emitReady();
  }

  protected onInputsChange(previous: DashboardEventRoutingInputs): void {
    const inputs = this.currentInputs;
    if (
      previous.canConsumeDashboardBack !== inputs.canConsumeDashboardBack ||
      previous.isMobileAppWebView !== inputs.isMobileAppWebView
    ) {
      this.emitBackState();
    }
    if (previous.dashboardContext !== inputs.dashboardContext) {
      this.emitReady();
    }
  }

  private emitBackState(): void {
    const { isMobileAppWebView, canConsumeDashboardBack } = this.currentInputs;
    if (!isMobileAppWebView) {
      return;
    }
    this.deps.events.emitDetached({
      type: "dashboardBackStateChanged",
      canConsumeBack: canConsumeDashboardBack,
    });
  }

  private emitReady(): void {
    this.deps.events.emitDetached({
      type: "dashboardReady",
      context: this.currentInputs.dashboardContext,
    });
  }

  private readonly reportCommandFailure = (error: unknown) =>
    Effect.sync(() =>
      this.deps.services.logger.error("Error routing dashboard event", {
        error,
      }),
    );

  private routeEvent(event: ExtUIEvent): Promise<void> {
    const { services } = this.deps;
    const signal = this.signal;
    const handlers = this.getHandlers(signal);
    return runBoundaryEffect(
      Effect.gen({ self: this }, function* () {
        // A router that closes right after the event no longer navigates.
        yield* Effect.promise(() => Promise.resolve());
        const commands = normalizeDashboardEventWithDiagnostics({
          event,
          logger: services.logger,
        });
        const pending = signal.aborted
          ? commands.filter(
              ({ type }) =>
                type === "executeEditorCommand" ||
                type === "addMention" ||
                type === "deleteNotesForSelector",
            )
          : commands;
        yield* routeDashboardEventCommands(pending, handlers).pipe(
          Effect.catch(this.reportCommandFailure),
        );
      }),
    );
  }

  private getHandlers(
    navigationSignal: AbortSignal,
  ): DashboardEventRouterHandlers {
    const inputs = this.currentInputs;
    return {
      openRoute: inputs.openRoute,
      showNotes: inputs.showNotes,
      navigateBack: () => {
        if (!this.currentInputs.canConsumeDashboardBack) {
          return;
        }
        this.currentInputs.handleNotesRouteBack({
          openSearch: this.currentInputs.openSearchRoute,
        });
      },
      addMention: (request) => inputs.addMention(request, { navigationSignal }),
      executeEditorCommand: (request) =>
        inputs.executeEditorCommand(request, { navigationSignal }),
      viewNote: inputs.viewNote,
      deleteNotesForSelector: inputs.deleteNotesForSelector,
    };
  }
}
