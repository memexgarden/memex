// @vitest-environment happy-dom
import { expect, it, onTestFinished } from "vitest";
import { SearchResultsPaneViewLogic } from "./search-results-pane-view-logic";

type PaneInputs = ConstructorParameters<
  typeof SearchResultsPaneViewLogic
>[0]["initialInputs"];
type ResultCards = Awaited<
  ReturnType<PaneInputs["loadSearchResultCardsModule"]>
>;

/** A module of a card renderer. The test answers its load. */
function createContentModule() {
  const load = Promise.withResolvers<object>();
  let loaded: object | null = null;
  void load.promise.then(
    (module) => {
      loaded = module;
    },
    () => {},
  );
  return {
    ...load,
    module: {
      source: "content",
      load: () => load.promise,
      getLoaded: () => loaded,
    },
  };
}

/** A pane without its result cards. The test answers each load of the cards. */
function setupPane(inputs?: Partial<PaneInputs>) {
  const loads: PromiseWithResolvers<ResultCards>[] = [];
  const reported: (string | undefined)[] = [];
  const initialInputs: PaneInputs = {
    loadSearchResultCardsModule: () => {
      const load = Promise.withResolvers<ResultCards>();
      loads.push(load);
      return load.promise;
    },
    initialSearchResultCardsModule: null,
    navigableVisibleResultIds: [],
    onVisibleResultIdsChange: () => {},
    onFocusResultIndex: () => {},
    contentModules: [],
    isResultSetLoading: false,
    ...inputs,
  };
  const logic = new SearchResultsPaneViewLogic({
    bgModules: {
      errorHandling: {
        events: {
          emitDetached: (event: { options?: { context?: string } }) =>
            reported.push(event.options?.context),
        },
      },
    } as never,
    initialInputs,
  });
  onTestFinished(() => logic.cleanup());
  return { logic, loads, reported, initialInputs };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it("reports and shows a failed load of the result cards", async () => {
  const { logic, loads, reported } = setupPane();
  await logic.initialize();
  loads[0].reject(new Error("Chunk missing"));
  await settle();

  expect(reported).toEqual(["search-results:load-result-cards"]);
  expect(logic.state).toMatchObject({
    loadResultCardsState: "error",
    loadResultCardsError: "Chunk missing",
  });
});

it("ignores a failed load of the closed pane after the pane opens again", async () => {
  const { logic, loads, reported } = setupPane();
  await logic.initialize();
  await logic.cleanup();
  await logic.initialize();
  loads[0].reject(new Error("Chunk missing"));
  await settle();
  expect(reported).toEqual([]);

  const cards = {} as ResultCards;
  loads[1].resolve(cards);
  await settle();
  expect(logic.state).toMatchObject({
    searchResultCardsModule: cards,
    loadResultCardsState: "success",
  });
});

const isHolding = ({ logic }: ReturnType<typeof setupPane>) =>
  logic.state.shouldHoldResultsForContentModules;

it("holds the first cards until all their renderers are loaded", async () => {
  const [notes, posts] = [createContentModule(), createContentModule()];
  const pane = setupPane({ contentModules: [notes.module, posts.module] });
  await pane.logic.initialize();
  expect(isHolding(pane)).toBe(true);

  notes.resolve({});
  await settle();
  expect(isHolding(pane)).toBe(true);

  posts.resolve({});
  await settle();
  expect(isHolding(pane)).toBe(false);
});

it("keeps the shown cards when more results need another renderer", async () => {
  const pane = setupPane();
  await pane.logic.initialize();
  const posts = createContentModule();

  pane.logic.receiveInputs({
    ...pane.initialInputs,
    contentModules: [posts.module],
  });
  expect(isHolding(pane)).toBe(false);

  pane.logic.receiveInputs({
    ...pane.initialInputs,
    contentModules: [posts.module],
    isResultSetLoading: true,
  });
  expect(isHolding(pane)).toBe(true);
});

it("shows the cards and reports one time when a renderer fails to load", async () => {
  const posts = createContentModule();
  const pane = setupPane({ contentModules: [posts.module] });
  await pane.logic.initialize();
  posts.reject(new Error("Chunk missing"));
  await settle();

  expect(isHolding(pane)).toBe(false);
  expect(pane.reported).toEqual(["search-results:load-content-modules"]);
});
