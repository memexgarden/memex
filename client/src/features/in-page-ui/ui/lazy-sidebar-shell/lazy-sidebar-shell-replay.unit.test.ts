import { expect, it, onTestFinished, vi } from "vitest";
import type { PdfContentEntity } from "@app/common/features/page-interactions/types";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import { setupLogicTest } from "@/features/core/tests/full-application";
import { watchCloudCalls } from "@/features/global-ui-state/ui/test-fixtures/cloud-call-watch";
import {
  runOnTestServer,
  setupSharedContentScriptApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { publishPdf } from "@/features/global-ui-state/ui/test-fixtures/test-pdf";
import { SidebarLogic } from "../sidebar/sidebar-logic";
import { LazySidebarShellLogic } from "./lazy-sidebar-shell-logic";
import type { FullSidebar } from "./types";

runOnTestServer();

type ContentScriptApp = Awaited<ReturnType<typeof setupSharedContentScriptApp>>;

const SAVE_PAGE = {
  type: "shortcutTriggered",
  shortcutId: "savePage",
} as const;

async function openUnsavedPdf(globalLogic: ContentScriptApp["logic"]) {
  const id: string = crypto.randomUUID();
  const pdf = {
    id,
    type: "pdf",
    title: "Paper",
    url: await publishPdf(id),
    created_at: 1,
    updated_at: 1,
    unsaved: true,
  } as PdfContentEntity & { unsaved: true };
  globalLogic.addContentEntitiesToCache([pdf]);
  globalLogic.setCurrentContentEntity(id);
  globalLogic.setViewerStorageReady(true);
  return pdf;
}

async function setupReplay() {
  const app = await setupSharedContentScriptApp({
    url: "https://example.com/start",
  });
  const server = watchCloudCalls(app);
  const { bgModules, logic: globalLogic, uiServices } = app;
  const uiCapabilities = createAppUICapabilities();
  const load = Promise.withResolvers<FullSidebar>();
  const Sidebar = () => null;
  const shell = new LazySidebarShellLogic({
    bgModules,
    events: globalLogic.events,
    globalLogic,
    initialInputs: {
      preloadSidebar: () => {},
      loadSidebar: () => load.promise,
      loadState: "success",
      needsSidebar: false,
      uiCapabilities,
    },
  });
  onTestFinished(() => shell.cleanup());
  await shell.initialize();

  let loadedSidebar: SidebarLogic | null = null;
  const finishLoad = async () => {
    load.resolve({ Sidebar, uiCapabilities });
    await vi.waitFor(() => expect(shell.state.sidebar).not.toBeNull());
    const { logic } = await setupLogicTest(
      {},
      () =>
        new SidebarLogic({
          services: uiServices,
          globalLogic,
          bgModules,
          initialInputs: {
            events: globalLogic.events,
            uiCapabilities,
            loadState: "success",
            canShowActivationIntro: false,
            isTriggerBlockedBySettings: false,
            useMobileActionBarLayout: false,
            shouldUseSideBySideMobileBrowserLayout: false,
            onInitialized: shell.handleLoadedSidebarReady,
          },
        }),
    );
    loadedSidebar = logic;
    return logic;
  };

  return {
    ...app,
    globalLogic,
    server,
    shell,
    finishLoad,
    sidebar: () => loadedSidebar!,
  };
}

it("drops a queued save from the previous page and keeps a request that only opens the sidebar", async () => {
  const app = await setupReplay();
  await openUnsavedPdf(app.globalLogic);

  await app.globalLogic.events.emit(SAVE_PAGE);
  await app.globalLogic.events.emit({
    type: "sidebarOpen",
    mode: "sidebar",
    forceOpen: true,
  });
  const page = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  page.happyDOM.setURL("https://example.com/next");

  const sidebar = await app.finishLoad();
  await vi.waitFor(() => expect(sidebar.state.mode).toBe("sidebar"));
  expect(await app.server.saved(app.firstUser.id)).toEqual([]);
}, 30_000);

it("stops replaying remaining queued requests after the shell unmounts mid-replay", async () => {
  const app = await setupReplay();
  const saves = app.server.holdEach("save-content-entity");
  await openUnsavedPdf(app.globalLogic);

  await app.globalLogic.events.emit(SAVE_PAGE);
  await app.globalLogic.events.emit({
    type: "sidebarOpen",
    mode: "sidebar",
    forceOpen: true,
  });

  const sidebar = await app.finishLoad();
  const { fail } = await saves.next();
  await app.shell.cleanup();
  fail(new Error("offline"));

  await vi.waitFor(() =>
    expect(sidebar.state.savePageState).not.toBe("running"),
  );
  expect(sidebar.state.mode).not.toBe("sidebar");
  expect(await app.server.saved(app.firstUser.id)).toEqual([]);
}, 30_000);
