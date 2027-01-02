import { afterEach, expect, it, vi } from "vitest";
import { holdActions, selectText } from "./test-highlighting-tooltip";
import { setupTooltipApp } from "./test-tooltip-app";

const press = { shiftKey: false };

afterEach(() => vi.restoreAllMocks());

/** A press on a new selection, before the code behind the buttons is there. */
async function setup() {
  const app = await setupTooltipApp();
  const { firstUser, server, storedHighlights } = app;
  return {
    ...app,
    actions: holdActions(),
    pressHighlight: () => {
      selectText("Selected words");
      app.tooltip.pressToolbarAction("highlight", press);
    },
    storedTypes: async () => (await storedHighlights()).map(({ type }) => type),
    storedQuotes: async () =>
      (await server.saved(firstUser.id)).flatMap(({ type, metadata }) =>
        type === "selector" ? [metadata.quote] : [],
      ),
  };
}

/** The waiting presses are over, and what they started was sent. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

it("stores one highlight with its note for a double press", async () => {
  const app = await setup();
  const { actions, pressHighlight, storedQuotes, storedTypes, tooltip } = app;
  pressHighlight();
  tooltip.pressToolbarAction("highlight", press);
  expect(tooltip.state.waitingActions).toEqual(["highlight"]);
  expect(await storedTypes()).toEqual([]);

  actions.finish();
  await expect.poll(storedTypes).toEqual(["annotation", "selector"]);
  await expect.poll(() => tooltip.state.waitingActions).toEqual([]);
  await settle();
  expect(await storedTypes()).toEqual(["annotation", "selector"]);
  expect(await storedQuotes()).toEqual(["Selected words"]);
  expect(app.errors).toEqual([]);
}, 30_000);

it("stores the text of a press from before the UI, also when other text is selected now", async () => {
  const app = await setup();
  const { range } = selectText("Hypertext is text");
  const userId = app.firstUser.id;
  app.globalLogic.events.emitDetached({
    type: "standbyToolbarPressed",
    press: { button: "highlight", ...press },
    origin: { range: range.cloneRange(), userId },
  });
  // This press is on other text, so it is not the same one again.
  app.pressHighlight();
  app.actions.finish();
  await expect
    .poll(async () => (await app.storedQuotes()).toSorted())
    .toEqual(["Hypertext is text", "Selected words"]);
  await expect.poll(() => app.tooltip.state.waitingActions).toEqual([]);
  await settle();
  expect(await app.storedQuotes()).toHaveLength(2);
  expect(app.errors).toEqual([]);
}, 30_000);

it.each([
  { code: "is there", isLoaded: true },
  { code: "still loads", isLoaded: false },
])(
  "drops a press of the account before, while the code $code",
  async ({ isLoaded }) => {
    const app = await setup();
    const { actions, second, server, storedTypes, tooltip } = app;
    const { range } = selectText("Selected words");
    await app.switchTo(second);
    app.globalLogic.acceptAuthenticatedUser(app.secondUser);
    app.openPage();
    if (isLoaded) actions.finish();
    app.globalLogic.events.emitDetached({
      type: "standbyToolbarPressed",
      press: { button: "highlight", ...press },
      origin: { range, userId: app.firstUser.id },
    });
    if (!isLoaded) actions.finish();
    await vi.waitFor(() => expect(tooltip.state.waitingActions).toEqual([]));
    await settle();
    expect(await server.saved(second.user.id)).toEqual([]);
    expect(await storedTypes()).toEqual([]);
    expect(app.errors).toEqual([]);
  },
  30_000,
);

it("opens a menu only for the account that pressed its button", async () => {
  const app = await setup();
  const { range } = selectText("Selected words");
  const pressMenus = (userId: string) => {
    for (const button of ["color", "more"] as const) {
      app.globalLogic.events.emitDetached({
        type: "standbyToolbarPressed",
        press: { button, ...press },
        origin: { range, userId },
      });
    }
  };
  pressMenus(app.secondUser.id);
  await settle();
  expect(app.tooltip.state).toMatchObject({
    isColorPickerOpen: false,
    isMoreMenuOpen: false,
  });
  pressMenus(app.firstUser.id);
  await expect.poll(() => app.tooltip.state.isMoreMenuOpen).toBe(true);
}, 30_000);

it("stores a highlight that waits for its code while the toolbar goes away", async () => {
  const { actions, errors, pressHighlight, storedTypes, tooltip } =
    await setup();
  pressHighlight();
  await tooltip.cleanup();
  actions.finish();
  await expect.poll(storedTypes).toEqual(["annotation", "selector"]);
  expect(errors).toEqual([]);
}, 30_000);

it("stores a colour that waits for its code while the toolbar goes away", async () => {
  const app = await setupTooltipApp();
  const { errors, storedHighlights } = app;
  const { selectorId } = await app.highlight("Selected words");
  const tooltip = await app.openTooltip();
  await tooltip.handleHighlightClick({ contentId: selectorId });
  const actions = holdActions();
  void tooltip.selectColor(4);
  await tooltip.cleanup();
  actions.finish();
  await expect
    .poll(async () =>
      (await storedHighlights()).find(({ id }) => id === selectorId),
    )
    .toMatchObject({ color: 4 });
  expect(errors).toEqual([]);
}, 30_000);

it("deletes a highlight when the delete waits for its code while the toolbar goes away", async () => {
  const app = await setupTooltipApp();
  const { errors, storedIds } = app;
  const { selectorId } = await app.highlight("Selected words");
  const tooltip = await app.openTooltip();
  await tooltip.handleHighlightClick({ contentId: selectorId });
  const actions = holdActions();
  void tooltip.deleteHighlight();
  await tooltip.cleanup();
  actions.finish();
  await expect.poll(storedIds).toEqual([]);
  expect(errors).toEqual([]);
}, 30_000);

it.each([
  { place: "on the open toolbar", closes: false },
  { place: "after the toolbar went away", closes: true },
])(
  "deletes the second of two waiting highlights $place when the first fails",
  async ({ closes }) => {
    const app = await setupTooltipApp();
    const first = await app.highlight("First words");
    const second = await app.highlight("Second words");
    await app.refuseDelete(first.selectorId);
    const tooltip = await app.openTooltip();
    const actions = holdActions();
    for (const { selectorId } of [first, second]) {
      await tooltip.handleHighlightClick({ contentId: selectorId });
      void tooltip.deleteHighlight();
    }
    if (closes) await tooltip.cleanup();
    actions.finish();
    await expect.poll(app.storedIds).toEqual([first.noteId, first.selectorId]);
    await expect.poll(() => app.errors).toHaveLength(1);
  },
  30_000,
);

it("logs an unexpected fault of a delete that finishes after the toolbar went away", async () => {
  const app = await setupTooltipApp();
  const { selectorId } = await app.highlight("Selected words");
  const tooltip = await app.openTooltip();
  await tooltip.handleHighlightClick({ contentId: selectorId });
  const actions = holdActions();
  void tooltip.deleteHighlight();
  await tooltip.cleanup();
  const fault = new Error("render fault");
  vi.spyOn(app.uiServices.annotations, "removeHighlights").mockImplementation(
    () => {
      throw fault;
    },
  );
  const logged = vi.spyOn(app.logger, "error").mockReturnValue(undefined);
  actions.finish();
  await expect
    .poll(() => logged.mock.calls)
    .toContainEqual([
      "Logic task failed with an unexpected defect",
      { task: "save", error: fault },
    ]);
}, 30_000);

it("tells the person when the code of a waiting highlight fails after the toolbar went away", async () => {
  const { actions, errors, pressHighlight, storedTypes, tooltip } =
    await setup();
  pressHighlight();
  await tooltip.cleanup();
  actions.fail();
  await expect
    .poll(() => errors)
    .toEqual(["Memex could not load this. Please try again."]);
  expect(await storedTypes()).toEqual([]);
}, 30_000);

it("drops a waiting highlight when the same page opens with another query", async () => {
  const { actions, errors, pressHighlight, storedTypes, tooltip } =
    await setup();
  pressHighlight();
  window.history.pushState(null, "", "?v=next-video");
  actions.finish();
  await vi.waitFor(() => expect(tooltip.state.waitingActions).toEqual([]));
  await settle();
  expect(await storedTypes()).toEqual([]);
  expect(errors).toEqual([]);
}, 30_000);

it("drops a waiting highlight when the account changes", async () => {
  const app = await setup();
  const { actions, second, server, storedTypes, tooltip } = app;
  app.pressHighlight();
  await app.switchTo(second);
  app.globalLogic.acceptAuthenticatedUser(app.secondUser);
  app.openPage();
  actions.finish();
  await vi.waitFor(() => expect(tooltip.state.waitingActions).toEqual([]));
  await settle();
  expect(await storedTypes()).toEqual([]);
  expect(await server.saved(second.user.id)).toEqual([]);
  expect(app.errors).toEqual([]);
}, 30_000);

it("stores the same press of the next account while the first still waits", async () => {
  const app = await setup();
  const { actions, second, server, storedTypes } = app;
  await app.sql.query(
    "insert into public.user_content_entities (user_id, content_id) values ($1, $2)",
    [second.user.id, app.pageId],
  );
  app.pressHighlight();
  await app.switchTo(second);
  app.globalLogic.acceptAuthenticatedUser(app.secondUser);
  app.openPage();
  app.tooltip.pressToolbarAction("highlight", press);
  actions.finish();
  const secondTypes = async () =>
    (await server.saved(second.user.id))
      .map(({ type }) => type)
      .filter((type) => type === "annotation" || type === "selector")
      .toSorted();
  await expect.poll(secondTypes).toEqual(["annotation", "selector"]);
  await expect.poll(() => app.tooltip.state.waitingActions).toEqual([]);
  await settle();
  expect(await secondTypes()).toEqual(["annotation", "selector"]);
  expect(await storedTypes()).toEqual([]);
  expect(app.errors).toEqual([]);
}, 30_000);

it("does not open the settings for the next account", async () => {
  const app = await setupTooltipApp();
  const { globalLogic, tooltip } = app;
  const sidebarEvents: string[] = [];
  globalLogic.events.listen(({ type }) => {
    if (type === "autoHighlightModeChanged" || type === "sidebarOpen")
      sidebarEvents.push(type);
  });
  const setSidebarReady = (isSidebarReady: boolean) =>
    tooltip.receiveInputs({
      events: globalLogic.events,
      isSidebarReady,
    } as never);
  setSidebarReady(false);
  tooltip.toggleAutoHighlightMode();
  tooltip.openSettings();
  await app.switchTo(app.second);
  globalLogic.acceptAuthenticatedUser(app.secondUser);
  setSidebarReady(true);
  await expect.poll(() => sidebarEvents).toEqual(["autoHighlightModeChanged"]);
  await settle();
  expect(sidebarEvents).toEqual(["autoHighlightModeChanged"]);
}, 30_000);
