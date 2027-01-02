// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { setupLogicTest } from "@/features/core/tests/full-application";
import type { MemexEditorRef } from "@/features/editor/types";
import {
  setCurrentPageUrl,
  setupContentScriptLogicTest,
} from "@/features/global-ui-state/ui/test-fixtures/content-script-harness";
import { DEFAULT_NOTES_EDITOR_ID } from "@/features/notes-list/types";
import { DashboardLogic, type DashboardProps } from "./dashboard-logic";
import { DashboardVideoChangeLogic } from "./dashboard-video-change-logic";
import { testColumnsInputs } from "./test-dashboard-logic";

it("keeps a half-written note open on its own page when a site changes its address", async () => {
  const {
    logic: globalLogic,
    services,
    bgModules,
  } = await setupContentScriptLogicTest({
    url: "https://example.com/first",
    remote: {
      pageInteractions: {
        getPersonalPageStatus: async () => ({ unsaved: true }),
      },
    },
  });
  const { logic: dashboard } = await setupLogicTest(
    {},
    () =>
      new DashboardLogic({
        services,
        bgModules,
        globalLogic,
        initialInputs: {
          context: "sidebar",
          events: globalLogic.events,
          columns: testColumnsInputs,
        } as unknown as DashboardProps,
      } as unknown as ConstructorParameters<typeof DashboardLogic>[0]),
  );
  const { logic } = await setupLogicTest(
    {},
    () =>
      new DashboardVideoChangeLogic({
        globalLogic,
        events: globalLogic.events,
        initialInputs: {
          dashboard,
          unpinTranscript: () => undefined,
          isNotesOpen: true,
        },
      }),
  );
  /** The note editor of the page, with its text. */
  const openEditor = (text: string | null) =>
    globalLogic.registerEditor(DEFAULT_NOTES_EDITOR_ID, {
      isEmpty: () => text == null,
      isEditable: () => true,
      getEditorJSONState: () => ({ type: "doc", content: [{ text }] }),
    } as unknown as MemexEditorRef);
  /** Opens a page, and gives the text that its new note editor starts with. */
  const open = async (url: string) => {
    setCurrentPageUrl(url);
    await globalLogic.remoteInterface.navigation.handleUrlChanged({
      url: window.location.href,
    });
    await vi.waitFor(() =>
      expect(globalLogic.state.currentContentEntity).toBeTruthy(),
    );
    return globalLogic
      .getPendingEditorCommands(DEFAULT_NOTES_EDITOR_ID)
      .flatMap(({ operations }) => operations);
  };
  dashboard.showNotesForDashboardRequest({});
  openEditor("half-written");

  const firstPageId = globalLogic.state.currentContentEntity;

  expect(await open("https://example.com/second")).toEqual([]);
  // The text stays in view, in the same editor, and a save goes to its page.
  expect(dashboard.state.selectedContentId).toBe(firstPageId);
  expect(logic.state.changeCount).toBe(0);
  expect(globalLogic.state.contentEntities[firstPageId!]).toBeDefined();

  dashboard.showNotesForDashboardRequest({});
  openEditor(null);
  expect(await open("https://example.com/third")).toEqual([]);
  // Without a text, the panel follows the page.
  expect(dashboard.state.selectedContentId).toBeUndefined();
});
