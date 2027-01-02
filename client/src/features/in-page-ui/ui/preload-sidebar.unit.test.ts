// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { SidebarPreloadTarget } from "@/features/core/live/ui/types";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";

const Part = () => null;
/** The large modules, by a short name. */
const MODULES: Record<string, [path: string, ...exports: string[]]> = {
  sidebar: ["./sidebar", "Sidebar"],
  dashboard: ["@/features/dashboard/ui", "Dashboard"],
  "notes route": [
    "@/features/dashboard/ui/routes/dashboard-notes-route",
    "DashboardNotesRouteSurface",
  ],
  notes: ["@/features/notes-list/ui", "NotesSidebarSurface", "NotesList"],
  "chat route": [
    "@/features/dashboard/ui/routes/dashboard-ai-chat-route",
    "DashboardAIChatRouteSurface",
  ],
  chat: ["@/features/app-runtime/ui/agent-chat-view", "AppAgentChatView"],
  timeline: [
    "@/features/ai-chat/ui/timeline/thread-timeline",
    "ThreadTimeline",
  ],
  search: ["@/features/search/ui/search-container", "SearchComponent"],
  cards: ["@/features/search/ui/result-cards"],
  "transcript route": [
    "@/features/dashboard/ui/routes/dashboard-transcript-route",
    "DashboardTranscriptRouteSurface",
  ],
  transcript: ["@/features/reader-sidebar/ui", "ReaderSidebar"],
  tags: ["@/features/tag-picker/ui", "TagPicker"],
  editor: ["@/features/editor/ui", "MemexEditor"],
  settings: ["@/features/settings/ui", "SettingsComponent"],
  "account menu": ["@/features/help/ui/memex-menu-overlay", "MemexMenuOverlay"],
};
const SHELL = ["dashboard", "sidebar"];

/** The modules that loaded, and those whose next load fails. */
const loaded: string[] = [];
const failing = new Set<string>();

beforeEach(() => {
  loaded.length = 0;
  failing.clear();
  // Each test starts as a page that loaded nothing yet.
  vi.resetModules();
  for (const [name, [path, ...exports]] of Object.entries(MODULES)) {
    vi.doMock(path, () => {
      if (failing.delete(name)) throw new Error(`no ${name}`);
      loaded.push(name);
      return Object.fromEntries(exports.map((key) => [key, Part]));
    });
  }
});

async function openPage() {
  const { preloadSidebar } = await import("./preload-sidebar");
  const events = new EventEmitter<ErrorHandlingBackgroundEvent>();
  const reports: ErrorHandlingBackgroundEvent[] = [];
  events.listen((event) => {
    reports.push(event);
  });
  return {
    reports,
    preload: async (target?: SidebarPreloadTarget) => {
      loaded.length = 0;
      preloadSidebar({ events }, target);
      await vi.dynamicImportSettled();
      return loaded.toSorted();
    },
  };
}

it("loads the sidebar and its Dashboard without a view for a button without a target", async () => {
  const page = await openPage();
  expect(await page.preload()).toEqual(SHELL);
  expect(await page.preload()).toEqual([]);
  expect(page.reports).toEqual([]);
}, 60_000);

it.each<[SidebarPreloadTarget, string[]]>([
  ["notes", ["editor", "notes", "notes route"]],
  ["chat", ["chat", "chat route", "editor", "timeline"]],
  ["search", ["cards", "search"]],
  ["transcript", ["transcript", "transcript route"]],
  ["tags", ["tags"]],
])(
  "loads only the code of %s, also after the sidebar",
  async (target, parts) => {
    const page = await openPage();
    await page.preload();
    expect(await page.preload(target)).toEqual(parts);
    expect(await page.preload(target)).toEqual([]);
    expect(page.reports).toEqual([]);
  },
  60_000,
);

it("loads the view of a button beside a sidebar that did not load yet", async () => {
  const page = await openPage();
  expect(await page.preload("notes")).toEqual(
    [...SHELL, "editor", "notes", "notes route"].toSorted(),
  );
}, 60_000);

it.each<[string, SidebarPreloadTarget | undefined, string]>([
  ["the sidebar", undefined, "sidebar"],
  ["a view", "notes", "notes route"],
])(
  "reports %s that does not load and loads it again on the next hover",
  async (_, target, name) => {
    const page = await openPage();
    failing.add(name);
    expect(await page.preload(target)).not.toContain(name);
    expect(page.reports).toMatchObject([
      {
        type: "captureError",
        options: {
          context: `Sidebar preloading: ${target ?? "dashboard"}`,
          errorClass: "yellow",
        },
      },
    ]);

    expect(await page.preload(target)).toContain(name);
    expect(page.reports).toHaveLength(1);
  },
  60_000,
);
