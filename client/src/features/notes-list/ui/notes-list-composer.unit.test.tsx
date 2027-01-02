// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "fetch": { "disableSameOriginPolicy": true } } }
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  buildSavedPage,
  runOnTestServer,
  seedOwnNote,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { MOBILE_UNSAVED_INPUT_STATE_MESSAGE_TYPE } from "@/features/mobile-browser/types";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import {
  ExtUIContextProvider,
  type ExtUIContextProviderProps,
} from "@/features/core/live/ui/context-provider";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay";
import { lazyAnnotationEditor } from "@/features/core/live/ui/lazy-ui-modules";
import { DEFAULT_NOTES_EDITOR_ID } from "../types";
import { NotesListComposer } from "./notes-list-composer";
import type { Props } from "./notes-list-props";
import { SOURCES } from "./test-notes-list-app";
import { useNotesListLogics } from "./use-notes-list-logics";

runOnTestServer();
afterEach(cleanup);

/** The first editor of a run also loads its modules. */
const EDITOR_WAIT = { timeout: 10_000 };

function Composer(props: Props) {
  const { context, logic, viewLogic, resolvedContentEntity } =
    useNotesListLogics(props);
  return (
    <NotesListComposer
      context={context}
      logic={logic}
      viewLogic={viewLogic}
      isAnnotationRepliesMode={false}
      annotationRelatedAnnotationsFilter="replies"
      initialNewNoteContent={props.initialNewNoteContent}
      initialNewNoteContentRequestKey={undefined}
      displayContext={props.displayContext}
      resolvedContentEntity={resolvedContentEntity}
      annotationReferenceSuppressionContentEntityId={undefined}
      hasNewNoteComposerActivated={false}
      canEditSelectedSource
      selectedNotesRenderKey="notes"
      isTagPickerOpen={false}
    />
  );
}

/** An open new note, and what the page tells the mobile app about its text. */
async function openNotes(
  options: Pick<Props, "initialNewNoteContent" | "keepsFocusOnPage"> = {},
) {
  const app = await setupSharedReadApp();
  const { globalLogic, uiServices: services, bgModules, answerOnServer } = app;
  const { page, externalId } = await seedOwnNote(app);
  // The setup brings its own window. The editor needs the one of this test.
  vi.unstubAllGlobals();
  globalLogic.addContentEntitiesToCache([buildSavedPage(page, externalId)]);
  answerOnServer(SOURCES);
  const reports: boolean[] = [];
  Object.assign(window, {
    ReactNativeWebView: {
      postMessage: (json: string) => {
        const message = JSON.parse(json);
        if (message.type === MOBILE_UNSAVED_INPUT_STATE_MESSAGE_TYPE)
          reports.push(message.hasUnsavedInput);
      },
    },
  });
  onTestFinished(() => {
    Reflect.deleteProperty(window, "ReactNativeWebView");
  });
  await lazyAnnotationEditor.load();
  const context = {
    services,
    bgModules,
    globalLogic,
    events: globalLogic.events,
    uiCapabilities: createAppUICapabilities(),
    lifecycle: "external",
  } as unknown as Omit<ExtUIContextProviderProps, "children">;
  const notesOf = (contentEntityId: string) => (
    <ExtUIContextProvider {...context}>
      <OverlayEnvironmentProvider anchor={document.body}>
        <Composer
          contentEntityId={contentEntityId}
          displayContext="sidebar"
          headerVariant="sidebar"
          {...options}
        />
      </OverlayEnvironmentProvider>
    </ExtUIContextProvider>
  );
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(notesOf(page));
  });
  const editor = await waitFor(() => {
    const ref = globalLogic.getEditor(DEFAULT_NOTES_EDITOR_ID);
    if (!ref?.isReady()) throw new Error("The new note editor is not ready");
    return ref;
  }, EDITOR_WAIT);
  await waitFor(
    () =>
      expect(globalLogic.state.notesLoadStateByContentEntityId[page]).toBe(
        "success",
      ),
    EDITOR_WAIT,
  );
  return {
    editor,
    globalLogic,
    view,
    showNotesOf: (id: string) => act(async () => view.rerender(notesOf(id))),
    hasUnsavedInput: () => reports.at(-1) ?? false,
  };
}

it("reports the text of a new note until it is cleared", async () => {
  const { editor, hasUnsavedInput } = await openNotes();
  expect(hasUnsavedInput()).toBe(false);
  act(() => editor.appendText("unsaved"));
  expect(hasUnsavedInput()).toBe(true);
  // A save and a cancel both clear the editor.
  act(() => editor.clearContent());
  expect(hasUnsavedInput()).toBe(false);
});

it("keeps the text of a new note when its page gets another ID", async () => {
  const { editor, globalLogic, showNotesOf } = await openNotes();
  act(() => editor.appendText("half-written"));
  await showNotesOf("stored-page-id");
  const shown = globalLogic.getEditor(DEFAULT_NOTES_EDITOR_ID);
  expect(JSON.stringify(shown?.getEditorJSONState())).toContain("half-written");
});

it("reports the text that a new note starts with", async () => {
  const { hasUnsavedInput } = await openNotes({
    initialNewNoteContent: "<p>quoted text</p>",
  });
  await waitFor(() => expect(hasUnsavedInput()).toBe(true), EDITOR_WAIT);
});

it("takes the report back when the notes close", async () => {
  const { editor, view, hasUnsavedInput } = await openNotes();
  act(() => editor.appendText("unsaved"));
  expect(hasUnsavedInput()).toBe(true);
  await act(async () => view.unmount());
  expect(hasUnsavedInput()).toBe(false);
});

it("focuses the new note when the notes open", async () => {
  const { globalLogic } = await openNotes();
  await waitFor(
    () =>
      expect(globalLogic.state.activeEditorId).toBe(DEFAULT_NOTES_EDITOR_ID),
    EDITOR_WAIT,
  );
});

it("leaves the focus on the page when the page changed under open notes", async () => {
  const { editor, globalLogic } = await openNotes({ keepsFocusOnPage: true });
  await editor.waitUntilReady();
  await act(async () => undefined);
  expect(globalLogic.state.activeEditorId).not.toBe(DEFAULT_NOTES_EDITOR_ID);
});
