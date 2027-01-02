// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { ExtUIContext } from "@/features/core/live/ui/context-provider";
import type {
  ExtUIContextType,
  ExtUIEvent,
} from "@/features/core/live/ui/types";
import { renderInApp } from "@/features/core/logic/use-logic-test-app";
import { DashboardActionBarPrimaryActions } from "@/features/dashboard/ui/action-bar/dashboard-action-bar-primary-actions";
import { buildActionRibbonButtonConfigs } from "./sidebar-action-ribbon-button-configs";

type RibbonParams = Parameters<typeof buildActionRibbonButtonConfigs>[0];
type RailProps = Parameters<typeof DashboardActionBarPrimaryActions>[0];

afterEach(cleanup);

function recordTargets() {
  const events = new EventEmitter<ExtUIEvent>();
  const targets: unknown[] = [];
  events.listen((event) => {
    if (event.type === "sidebarPreloadRequested") targets.push(event.target);
  });
  return { events, targets };
}

it("loads the part of each button of the ribbon", () => {
  const { events, targets } = recordTargets();
  const parts = {
    preloadAccountMenu: vi.fn(() => void targets.push("account menu")),
    preloadSettings: vi.fn(() => void targets.push("settings")),
  };
  const configs = buildActionRibbonButtonConfigs({
    events,
    ...parts,
    getTooltip: () => null,
    getStaticTooltip: () => undefined,
    getSearchTooltip: () => null,
    getAskTooltip: () => null,
    shouldShowTranscriptAction: true,
    viewLogic: {},
  } as unknown as RibbonParams);
  const loadedBy = configs.map(({ id, onPreload }) => {
    targets.length = 0;
    onPreload?.();
    return [id, ...targets];
  });
  expect(loadedBy).toEqual([
    ["savePage"],
    ["addTags", "tags"],
    ["search", "search"],
    ["ask", "chat"],
    ["transcript", "transcript"],
    ["notes", "notes"],
    ["blockSite", "settings"],
    ["settings", "account menu"],
    ["hide"],
  ]);
});

it("loads the view of each button of the rail on its focus", () => {
  const { events, targets } = recordTargets();
  const props = {
    logic: { setSavePageButtonFocused: () => {} },
    state: { hoveredMode: null, isAddContentMenuOpen: false },
    displayContext: "sidebar",
    activeMode: "search",
    showAskAction: true,
    shouldShowPrimaryActionButton: true,
    sidebarShellState: {
      canToggleSideBySide: false,
      displayMode: "overlay",
      canShowTranscript: true,
    },
    sidebarActionSize: "icon-sm",
    tooltipPlacement: "left",
    shortcutSettings: { config: { enabled: false } },
  } as unknown as RailProps;
  renderInApp(
    <ExtUIContext.Provider value={{ events } as unknown as ExtUIContextType}>
      <DashboardActionBarPrimaryActions {...props} />
    </ExtUIContext.Provider>,
  );
  const loadedBy = screen.getAllByRole("button").map((button) => {
    targets.length = 0;
    fireEvent.focusIn(button);
    return [button.getAttribute("aria-label"), ...targets];
  });
  expect(loadedBy).toEqual([
    ["Save page"],
    ["Tag page", "tags"],
    ["My Library", "search"],
    ["Ask AI", "chat"],
    ["Show notes", "notes"],
    ["Show transcript", "transcript"],
  ]);
});
