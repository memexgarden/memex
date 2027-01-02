// @vitest-environment jsdom
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupLogicTest } from "@/features/core/tests/full-application";
import {
  createHighlightAnchoringFixture,
  createTestSelector as selector,
} from "./test-highlight-anchoring";

/** With `holdRenders`, each render waits until the test resolves its gate. */
async function setup({ holdRenders = true } = {}) {
  const { createLogic, ...fixture } = createHighlightAnchoringFixture({
    entities: [
      selector("one"),
      selector("two"),
      selector("chunk", { selector_type: "text_chunk" }),
    ],
    viewerIntegration: true,
  });
  const { annotations } = fixture;
  for (const id of ["one", "two", "chunk"]) annotations.anchorable.add(id);
  const gates: PromiseWithResolvers<void>[] = [];
  const draw = annotations.renderHighlights;
  if (holdRenders) {
    annotations.renderHighlights = (selectors) =>
      Effect.suspend(() => {
        const gate = Promise.withResolvers<void>();
        gates.push(gate);
        return Effect.promise(() => gate.promise).pipe(
          Effect.andThen(draw(selectors)),
        );
      });
  }
  const { logic } = await setupLogicTest({}, createLogic);
  const waitForRenders = (count: number) =>
    vi.waitFor(() => expect(gates).toHaveLength(count));
  return { ...fixture, logic, gates, waitForRenders };
}

const drawn = (id: string) => [
  ...document.querySelectorAll(`[data-content-id="${id}"]`),
];

afterEach(() => document.body.replaceChildren());

describe("overlapping renders in a viewer", () => {
  it.each([
    [0, 1],
    [1, 0],
  ])("keeps the highlights of both renders (%i ends first)", async (a, b) => {
    const { logic, gates, waitForRenders } = await setup();
    const renders = [
      logic.renderHighlights([selector("one")]),
      logic.renderHighlights([selector("two")]),
    ];
    await waitForRenders(2);
    gates[a].resolve();
    await renders[a];
    gates[b].resolve();
    await renders[b];

    for (const id of ["one", "two"]) {
      expect(logic.state.renderedHighlights.get(id)).toEqual(drawn(id));
      expect(drawn(id)).toHaveLength(1);
    }
  });

  it("keeps only the newer render of one highlight", async () => {
    const { logic, gates, waitForRenders } = await setup();
    const older = logic.renderHighlights([selector("one")]);
    const newer = logic.renderHighlights([selector("one")]);
    await waitForRenders(2);
    gates[1].resolve();
    await newer;
    const [node] = drawn("one");
    gates[0].resolve();
    await older;

    expect(drawn("one")).toEqual([node]);
    expect(logic.state.renderedHighlights.get("one")).toEqual([node]);
  });

  it("does not bring back a highlight that was removed or cleared", async () => {
    const { logic, gates, waitForRenders } = await setup();
    const render = logic.renderHighlights([selector("one"), selector("two")]);
    await waitForRenders(1);
    logic.removeHighlight("one");
    gates[0].resolve();
    await render;
    expect([...logic.state.renderedHighlights.keys()]).toEqual(["two"]);
    expect(drawn("one")).toEqual([]);

    const cleared = logic.renderHighlights([selector("one")]);
    await waitForRenders(2);
    logic.clearRenderedHighlights();
    gates[1].resolve();
    await cleared;
    expect(logic.state.renderedHighlights.size).toBe(0);
    expect(drawn("one")).toEqual([]);
  });

  it.each(["one", "chunk"])(
    "finishes a jump to %s when all highlights render again",
    async (id) => {
      const { logic, annotations, gates, waitForRenders } = await setup();
      const jump = logic.anchorAndScrollToSelector(id);
      await waitForRenders(1);
      const rerender = logic.rerenderHighlightsForCurrentState();
      await waitForRenders(2);
      gates[0].resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      gates[1].resolve();
      await Promise.all([jump, rerender]);

      expect(annotations.focused.get(id)).toBe(true);
      expect(drawn(id)).toHaveLength(1);
      expect(new Set(logic.state.renderedHighlights.keys())).toEqual(
        new Set(["one", "two", id]),
      );
    },
  );
});

it("returns a new highlight after a restart without drawing it on the new run", async () => {
  const { logic, annotations } = await setup({ holdRenders: false });
  const gate = Promise.withResolvers<void>();
  const create = annotations.createHighlightSelector;
  annotations.createHighlightSelector = (...args) =>
    Effect.promise(() => gate.promise).pipe(Effect.andThen(create(...args)));
  const paragraph = document.createElement("p");
  paragraph.textContent = "quote";
  document.body.append(paragraph);
  const range = document.createRange();
  range.selectNodeContents(paragraph);

  const added = logic.addHighlight(range);
  await logic.cleanup();
  await logic.initialize();
  gate.resolve();

  expect(await added).toMatchObject({ id: "new", quote: "quote" });
  expect(annotations.renderCalls).toEqual([]);
});
