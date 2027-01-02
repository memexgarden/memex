import { Window } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DashboardDisplayContext } from "../utils/action-bar-layout";
import {
  DashboardSearchNavigationLogic,
  type DashboardSearchNavigationDeps,
} from "./dashboard-search-navigation-logic";

function createNavigation(options: {
  dashboardContext: DashboardDisplayContext;
  isMobilePhone: boolean;
  shouldUseSingleRouteLayout: boolean;
  aiProviderConnectionsLoadState?: "pristine" | "running" | "success" | "error";
  hasConnectedProvider?: boolean;
  onOpenDashboard?: () => Promise<void>;
}) {
  const requestAiSetupIfMissing = vi.fn(async () => true);
  const showEvent = vi.fn();
  const captureError = vi.fn();
  const showAiSetup = vi.fn();

  const deps = {
    dashboardOwner: {},
    searchPersistence: {},
    errorHandling: { events: { emitDetached: captureError } },
    settings: {
      state: {
        settings: {
          aiChat: {
            config: {
              aiProviderConnections: [],
            },
          },
        },
        settingsLoadState: "success",
        settingsLoadError: null,
        aiProviderConnectionsLoadState:
          options.aiProviderConnectionsLoadState ?? "success",
        aiProviderConnectionsLoadError: null,
        settingsMutationState: "pristine",
        settingsMutationError: null,
      },
    },
    initialInputs: {
      dashboardContext: options.dashboardContext,
      routePathPrefix: undefined,
      shouldUseSingleRouteLayout: options.shouldUseSingleRouteLayout,
      readContentCache: () => ({}) as never,
      requestAiSetupIfMissing,
      hasConnectedAIProvider: () => options.hasConnectedProvider ?? false,
      showAiSetup,
      dashboard: {
        hideActiveSidebar: vi.fn(),
        openActiveSidebarOverlay: vi.fn(),
        setActiveRoute: vi.fn(),
        setShowAIChat: vi.fn(),
      },
      columns: {
        activateDashboardRoute: vi.fn(() => true),
        clearInactiveRouteStateForRouteSwitch: vi.fn(),
        isDashboardColumnVisible: vi.fn(() => false),
        persistDashboardSurfaceLayout: vi.fn(),
        readColumns: vi.fn(() => ({
          primaryColumn: "search" as const,
          secondaryColumn: null,
        })),
        setAskSearchMode: vi.fn(),
        setPrimaryColumn: vi.fn(),
        showColumns: vi.fn(),
        syncDashboardUrl: vi.fn(),
      },
      events: { emitDetached: showEvent },
      onOpenDashboard: options.onOpenDashboard,
      initialAgentSessionId: undefined,
      opensSearchColumnOnMount: false,
      hasInitialSelectedDashboardView: false,
      isMobilePhone: options.isMobilePhone,
      createSelectionController: () => ({}) as never,
    },
  } as unknown as DashboardSearchNavigationDeps;

  return {
    logic: new DashboardSearchNavigationLogic(deps),
    requestAiSetupIfMissing,
    showAiSetup,
    showEvent,
    captureError,
  };
}

describe("actions that start again while they run", () => {
  it("opens the dashboard once, shows a failure and can open it again", async () => {
    const opens: PromiseWithResolvers<void>[] = [];
    const { logic, showEvent, captureError } = createNavigation({
      dashboardContext: "sidebar",
      isMobilePhone: false,
      shouldUseSingleRouteLayout: false,
      onOpenDashboard: () => {
        const open = Promise.withResolvers<void>();
        opens.push(open);
        return open.promise;
      },
    });
    const click = () =>
      logic.selectUnifiedMode("search", {
        openInSideColumn: false,
        shiftKey: true,
      });
    click();
    click();
    expect(opens).toHaveLength(1);

    const failure = new Error("Extension closed");
    opens[0].reject(failure);
    await vi.waitFor(() =>
      expect(showEvent).toHaveBeenCalledWith({
        type: "showError",
        errorCategory: "red",
        message: "Could not open the dashboard. Try again.",
      }),
    );
    expect(captureError).toHaveBeenCalledWith(
      expect.objectContaining({ type: "captureError", error: failure }),
    );
    await vi.waitFor(() =>
      expect(logic.state.openDashboardState).toBe("error"),
    );
    click();
    expect(opens).toHaveLength(2);
    opens[1].resolve();
  });

  it("checks the AI connection once while the first check runs", async () => {
    const { logic, requestAiSetupIfMissing } = createNavigation({
      dashboardContext: "dashboard",
      isMobilePhone: true,
      shouldUseSingleRouteLayout: true,
    });
    const check = Promise.withResolvers<boolean>();
    requestAiSetupIfMissing.mockReturnValueOnce(check.promise);
    logic.shouldBlockAgentChat();
    logic.shouldBlockAgentChat();
    expect(requestAiSetupIfMissing).toHaveBeenCalledOnce();
    check.resolve(true);
  });
});

describe("DashboardSearchNavigationLogic.shouldBlockAgentChat", () => {
  it("never stacks the phone setup sheet on top of an open sidebar sheet", () => {
    const { logic, requestAiSetupIfMissing, showAiSetup } = createNavigation({
      dashboardContext: "sidebar",
      isMobilePhone: true,
      shouldUseSingleRouteLayout: true,
      aiProviderConnectionsLoadState: "success",
      hasConnectedProvider: false,
    });

    expect(logic.shouldBlockAgentChat()).toBe(true);
    expect(requestAiSetupIfMissing).not.toHaveBeenCalled();
    expect(showAiSetup).toHaveBeenCalledTimes(1);
  });

  it("keeps the phone dashboard overlay flow when outside the sidebar", () => {
    const { logic, requestAiSetupIfMissing, showAiSetup } = createNavigation({
      dashboardContext: "dashboard",
      isMobilePhone: true,
      shouldUseSingleRouteLayout: true,
      aiProviderConnectionsLoadState: "success",
      hasConnectedProvider: false,
    });

    expect(logic.shouldBlockAgentChat()).toBe(false);
    expect(requestAiSetupIfMissing).toHaveBeenCalledTimes(1);
    expect(showAiSetup).not.toHaveBeenCalled();
  });
});

describe("the address when the open chat closes", () => {
  afterEach(() => vi.unstubAllGlobals());

  const closeChatAt = (path: string) => {
    const page = new Window({ url: `https://memex.example${path}` });
    vi.stubGlobal("window", page);
    const { logic } = createNavigation({
      dashboardContext: "dashboard",
      isMobilePhone: false,
      shouldUseSingleRouteLayout: false,
    });
    logic.syncAgentSessionRoute(undefined);
    return page.location.pathname + page.location.search;
  };

  it("no longer names the thread, so a reload does not ask for it", () => {
    expect(closeChatAt("/dashboard/ask?agentSessionId=thread-1")).toBe(
      "/dashboard/ask",
    );
  });

  it("stays when another route is open in front of the chat", () => {
    expect(closeChatAt("/dashboard/notes?content_id=page-1")).toBe(
      "/dashboard/notes?content_id=page-1",
    );
  });
});
