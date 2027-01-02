// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import {
  lazyNotesList,
  lazySearchContainer,
} from "@/features/core/live/ui/lazy-app-ui-modules";
import {
  lazyMarkdownContent,
  lazyMemexEditor,
  lazyMemexStaticContent,
} from "@/features/core/live/ui/lazy-ui-modules";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";
import { getLoadedSearchResultCardsModule } from "@/features/search/ui/search-container/prepaint-text-height";
import { preloadSidebarDashboard } from "./dashboard-surface";

it("makes the mobile Notes editor and result cards ready before opening the sheet and leaves chat lazy", async () => {
  const events = new EventEmitter<ErrorHandlingBackgroundEvent>();
  const errors: ErrorHandlingBackgroundEvent[] = [];
  events.listen((event) => {
    errors.push(event);
  });
  expect(lazyNotesList.getLoaded()).toBeNull();
  expect(lazyMemexEditor.getLoaded()).toBeNull();

  preloadSidebarDashboard({ events }, "mobile");
  await vi.dynamicImportSettled();

  expect(errors).toEqual([]);
  expect(lazyNotesList.getLoaded()?.NotesSidebarSurface).toBeDefined();
  expect(lazyMemexEditor.getLoaded()).not.toBeNull();
  expect(lazyMemexStaticContent.getLoaded()).not.toBeNull();
  expect(lazySearchContainer.getLoaded()).not.toBeNull();
  expect(getLoadedSearchResultCardsModule()).not.toBeNull();
  // AgentChatView also loads its markdown renderer on first use.
  expect(lazyMarkdownContent.getLoaded()).toBeNull();
}, 30_000);
