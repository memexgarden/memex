import { expect, it, onTestFinished } from "vitest";
import { DEFAULT_SEARCH_LIMIT } from "@app/common/features/search/utils/search-constants";
import { setupLogicTest } from "@/features/core/tests/full-application";
import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
import {
  buildSavedPage,
  setupSharedReadApp,
} from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";
import { EntityResultListLogic } from "./entity-result-list-logic";
import { getContentEntitySetEntityReadinessKey } from "./search-content-entity-set";
import type { SearchLogicProps } from "./search-logic-types";

const createIds = (count: number) =>
  Array.from({ length: count }, () => crypto.randomUUID());

/** A list of saved pages, with the real global Logic and background modules. */
async function openList(
  ids: string[],
  { cachedIds = ids, updateMode = "patch" as const } = {},
) {
  const app = await setupSharedReadApp();
  const { globalLogic, uiServices, bgModules } = app;
  const cache = (cached: string[]) =>
    globalLogic.addContentEntitiesToCache(
      cached.map((id) => buildSavedPage(id)),
    );
  cache(cachedIds);
  const getInputs = (
    shownIds: string[],
    inputs?: Partial<SearchLogicProps>,
  ): SearchLogicProps => ({
    globalState: globalLogic.state,
    events: globalLogic.events,
    uiCapabilities: createAppUICapabilities(),
    displayContext: "sidebar",
    contentEntitySet: { key: "notes", ids: shownIds, updateMode },
    contentEntitySetLoadState: "success",
    contentEntitySetEntityReadinessKey: getContentEntitySetEntityReadinessKey(
      shownIds,
      globalLogic.state.contentEntities,
    ),
    ...inputs,
  });
  const { logic } = await setupLogicTest(
    {},
    () =>
      new EntityResultListLogic({
        services: uiServices,
        bgModules,
        globalLogic,
        tags: globalLogic.plugins.tags.reader,
        initialInputs: getInputs(ids),
      }),
  );
  return {
    ...app,
    logic,
    cache,
    show: (shownIds: string[], inputs?: Partial<SearchLogicProps>) =>
      logic.receiveInputs(getInputs(shownIds, inputs)),
    shownIds: () => logic.state.filteredResults.map(({ id }) => id),
  };
}

it("shows the entities of the set in its order", async () => {
  const ids = createIds(3);
  const { logic, shownIds } = await openList(ids);
  expect(logic.state).toMatchObject({
    loadState: "success",
    canLoadMore: false,
  });
  expect(shownIds()).toEqual(ids);
}, 30_000);

it("waits for the entities that the cache misses", async () => {
  const ids = createIds(2);
  const { logic, cache, show, shownIds } = await openList(ids, {
    cachedIds: [],
  });
  expect(logic.state.loadState).toBe("running");
  expect(shownIds()).toEqual([]);

  cache(ids);
  show(ids);

  await expect.poll(() => logic.state.loadState).toBe("success");
  expect(shownIds()).toEqual(ids);
}, 30_000);

it("adds and removes entities without a new loading state", async () => {
  const [first, second, third] = createIds(3);
  const { logic, cache, show, shownIds } = await openList([first, second]);
  const loadStates: string[] = [];
  onTestFinished(
    logic.subscribe(() => {
      loadStates.push(logic.state.loadState);
    }),
  );

  cache([third]);
  show([third, first]);

  await expect.poll(shownIds).toEqual([third, first]);
  expect(new Set(loadStates)).toEqual(new Set(["success"]));
}, 30_000);

it("shows another set in place of the previous one", async () => {
  const [first, second] = createIds(2);
  const { logic, cache, show, shownIds } = await openList([first]);
  cache([second]);

  show([second], {
    contentEntitySet: { key: "other", ids: [second], updateMode: "reload" },
  });

  await expect.poll(shownIds).toEqual([second]);
  expect(logic.state.loadState).toBe("success");
}, 30_000);

it("loads the next entities of a long set", async () => {
  const ids = createIds(DEFAULT_SEARCH_LIMIT + 2);
  const { logic, shownIds } = await openList(ids);
  expect(logic.state.canLoadMore).toBe(true);
  expect(shownIds()).toEqual(ids.slice(0, DEFAULT_SEARCH_LIMIT));

  logic.tryTriggerLoadMore(true);

  await expect.poll(shownIds).toEqual(ids);
  expect(logic.state).toMatchObject({
    canLoadMore: false,
    loadMoreState: "success",
  });
}, 30_000);

it("shows a change of an entity", async () => {
  const [id] = createIds(1);
  const { logic, globalLogic } = await openList([id]);

  await globalLogic.events.emit({
    type: "entityUpdated",
    entity: { ...buildSavedPage(id), title: "New title" } as never,
  });

  expect(logic.state.filteredResults).toMatchObject([
    { id, title: "New title" },
  ]);
}, 30_000);
