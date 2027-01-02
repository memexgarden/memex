// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type {
  ContentEntity,
  TagEntity,
} from "@app/common/features/page-interactions/types";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import {
  ExtUIContextProvider,
  type ExtUIContextProviderProps,
} from "@/features/core/live/ui/context-provider";
import { OverlayEnvironmentProvider } from "@/features/core/ui/components/overlay/context";
import { MemexStaticContent } from "@/features/editor/ui/static-content";
import {
  buildPageEntity,
  buildTestUser,
  setupGlobalUILogicTest,
} from "@/features/global-ui-state/ui/test-fixtures/global-ui-harness";
import { useScopedResultEditorRuntime } from "@/features/search/ui/result-cards/utils/scoped-result-editor-runtime";

// jsdom has no media queries, and the device info reads one.
vi.stubGlobal("matchMedia", () => ({ matches: false }));

afterEach(cleanup);

const PAGE_ID = "referenced-page";
const TAG_ID = "referenced-tag";

const buildPage = (title: string): ContentEntity => ({
  ...buildPageEntity(PAGE_ID),
  title,
});

const buildTag = (name: string): TagEntity => ({
  id: TAG_ID,
  type: "tag",
  name,
  created_at: 1,
  updated_at: 1,
});

const reference = (attrs: Record<string, string>) => ({
  type: "paragraph",
  content: [{ type: "memex-reference", attrs }],
});

/** A note of a search result card, which has a content cache of its own. */
async function renderCardNote() {
  const { globalLogic, services, bgModules } = await setupGlobalUILogicTest({
    initialUser: buildTestUser(),
  });
  globalLogic.addContentEntitiesToCache([buildPage("Root title")]);
  globalLogic.plugins.tags.cacheTagEntities([buildTag("Old tag")]);
  const uiCapabilities = createAppUICapabilities();
  const context = {
    services,
    bgModules,
    globalLogic,
    events: globalLogic.events,
    uiCapabilities,
    lifecycle: "external",
  } as unknown as Omit<ExtUIContextProviderProps, "children">;
  const content = {
    type: "doc",
    content: [reference({ contentId: PAGE_ID }), reference({ tagId: TAG_ID })],
  };

  function CardNote(props: { page: ContentEntity }) {
    const runtime = useScopedResultEditorRuntime({
      uiCapabilities,
      services: context.services,
      bgModules: context.bgModules,
      events: context.events,
      globalLogic: context.globalLogic,
      contentEntitiesById: { [PAGE_ID]: props.page },
      referencesByContentEntityId: {},
      tagEntitiesById: {},
      currentContentEntity: undefined,
      deviceInfo: undefined,
    });
    return runtime ? (
      <MemexStaticContent runtime={runtime} content={content} editorId="note" />
    ) : null;
  }
  const card = (page: ContentEntity) => (
    <ExtUIContextProvider {...context}>
      <OverlayEnvironmentProvider anchor={document.body}>
        <CardNote page={page} />
      </OverlayEnvironmentProvider>
    </ExtUIContextProvider>
  );
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(card(buildPage("Card title")));
  });
  return {
    globalLogic,
    text: () => view.container.textContent,
    showPage: (page: ContentEntity) =>
      act(async () => view.rerender(card(page))),
  };
}

it("shows references from the card's own cache and follows its changes", async () => {
  const { globalLogic, text, showPage } = await renderCardNote();
  expect(text()).toContain("Card title");

  await act(async () => {
    globalLogic.addContentEntitiesToCache([buildPage("New root title")]);
  });
  expect(text()).toContain("Card title");
  expect(text()).not.toContain("root title");

  await showPage(buildPage("New card title"));
  expect(text()).toContain("New card title");
});

it("shows the new name of a tag that changes", async () => {
  const { globalLogic, text } = await renderCardNote();
  expect(text()).toContain("Old tag");

  await act(async () => {
    globalLogic.plugins.tags.cacheTagEntities([buildTag("New tag")]);
  });

  expect(text()).toContain("New tag");
  expect(text()).not.toContain("Old tag");
});
