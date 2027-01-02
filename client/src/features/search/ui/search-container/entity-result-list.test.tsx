// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "fetch": { "disableSameOriginPolicy": true } } }
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import {
  ExtUIContextProvider,
  type ExtUIContextProviderProps,
} from "@/features/core/live/ui/context-provider";
import { lazyEntityResultList } from "@/features/core/live/ui/lazy-app-ui-modules";
import { lazyContentTypeBodies } from "@/features/core/live/ui/lazy-ui-modules";
import { FrontendAppProvider } from "@/features/core/ui/frontend-app-context";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay";
import { buildAnnotationEntity } from "@/features/global-ui-state/ui/test-fixtures/global-ui-harness";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** happy-dom draws no text, so each character has the same width here. */
class FakeOffscreenCanvas {
  getContext() {
    return {
      font: "",
      measureText: (text: string) => ({ width: text.length * 8 }),
    };
  }
}

/** A list of two notes, as the notes of a page show them. */
async function openNotes(options?: { startsWithEdit: boolean }) {
  const app = await setupSharedReadApp();
  const { globalLogic, uiServices, bgModules, capturedErrors } = app;
  // The setup brings its own window. The cards need the one of this test.
  vi.unstubAllGlobals();
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
  const notes = ["First note", "Second note"].map((text) =>
    buildAnnotationEntity(crypto.randomUUID(), text, {
      user_id: app.firstUser.id,
    }),
  );
  globalLogic.addContentEntitiesToCache(notes);
  const { EntityResultList } = await lazyEntityResultList.load();
  const context = {
    services: uiServices,
    bgModules,
    globalLogic,
    events: globalLogic.events,
    uiCapabilities: createAppUICapabilities(),
    lifecycle: "external",
  } as unknown as Omit<ExtUIContextProviderProps, "children">;
  const list = (ids: string[]) => (
    <FrontendAppProvider
      app={{ services: uiServices, api: { background: bgModules } } as never}
    >
      <ExtUIContextProvider {...context}>
        <OverlayEnvironmentProvider anchor={document.body}>
          <EntityResultList
            contentEntitySet={{ key: "notes", ids, updateMode: "patch" }}
            contentEntitySetLoadState="success"
            displayContext="sidebar"
            resultCardEditorContext="notes"
            forceSingleColumnCards
            hideEndOfResultsFooter
            onOpenNotes={() => {}}
            isResultEntityEditable={() => true}
            initialEditContentEntityId={
              options?.startsWithEdit ? notes[0].id : undefined
            }
          />
        </OverlayEnvironmentProvider>
      </ExtUIContextProvider>
    </FrontendAppProvider>
  );
  const ids = notes.map(({ id }) => id);
  const view = render(list(ids));
  await act(async () => undefined);
  return {
    ids,
    capturedErrors,
    show: (shownIds: string[]) =>
      act(async () => view.rerender(list(shownIds))),
  };
}

it("shows the notes without loading the cards of saved content", async () => {
  const loadBodies = vi.spyOn(lazyContentTypeBodies, "load");
  const { ids, show, capturedErrors } = await openNotes();

  expect(await screen.findByText("First note")).toBeTruthy();
  expect(screen.getByText("Second note")).toBeTruthy();

  await show([ids[1]]);
  await expect.poll(() => screen.queryByText("First note")).toBeNull();
  expect(screen.getByText("Second note")).toBeTruthy();
  expect(loadBodies).not.toHaveBeenCalled();
  expect(capturedErrors).toEqual([]);
}, 60_000);

it("opens the editor of the note that the caller names", async () => {
  await openNotes({ startsWithEdit: true });

  const editor = await screen.findByRole(
    "textbox",
    {},
    // The first editor of a run also loads its modules.
    { timeout: 20_000 },
  );
  expect(editor.textContent).toContain("First note");
  expect(screen.getByText("Second note")).toBeTruthy();
}, 60_000);
