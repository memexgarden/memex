// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { lazyContentTypeBodies } from "@/features/core/live/ui/lazy-ui-modules";
import { ContentTypeBodiesFallback } from "./content-type-bodies-fallback";
import { annotation, video } from "./test-result-card-shell";
import { needsContentTypeBodies } from "./render-result-card-content";
import { UniversalResultCardViewLogic } from "./universal-result-card-view-logic";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** A card outside a list, while the bodies are not loaded. */
async function openCard(entity: typeof video) {
  const loads: PromiseWithResolvers<never>[] = [];
  vi.spyOn(lazyContentTypeBodies, "getLoaded").mockReturnValue(null);
  vi.spyOn(lazyContentTypeBodies, "load").mockImplementation(() => {
    const load = Promise.withResolvers<never>();
    loads.push(load);
    return load.promise;
  });
  const reports: (string | undefined)[] = [];
  const logic = new UniversalResultCardViewLogic({
    storage: {},
    api: {},
    services: {} as never,
    initialInputs: {
      resolvedEntityKey: entity.id,
      passedEntity: entity,
      rawContentEntitiesById: {},
      emitEvent: () => {},
      errorHandling: {
        events: {
          emitDetached: (event: { options?: { context?: string } }) =>
            reports.push(event.options?.context),
        },
      } as never,
    },
  });
  await logic.initialize();
  return { logic, loads, reports };
}

it("loads no bodies of saved content for a note", async () => {
  expect(needsContentTypeBodies(annotation)).toBe(false);
  const { loads, logic } = await openCard(annotation);
  expect(loads).toEqual([]);
  await logic.cleanup();
});

it("loads the bodies for a card that shows before them", async () => {
  expect(needsContentTypeBodies(video)).toBe(true);
  const { loads, logic } = await openCard(video);
  expect(loads).toHaveLength(1);

  const bodies = {} as never;
  loads[0].resolve(bodies);

  await expect.poll(() => logic.state.contentTypeBodies).toBe(bodies);
  await logic.cleanup();
});

it("reports a failed load and loads again when the user asks for it", async () => {
  const { loads, logic, reports } = await openCard(video);
  loads[0].reject(new Error("Chunk missing"));
  await expect.poll(() => logic.state.loadContentTypeBodiesState).toBe("error");
  expect(reports).toEqual(["result-card:load-content-type-bodies"]);

  render(
    <ContentTypeBodiesFallback
      hasFailed
      onRetry={logic.loadContentTypeBodies}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(loads).toHaveLength(2);
  loads[1].resolve({} as never);
  await expect.poll(() => logic.state.contentTypeBodies).not.toBeNull();
  await logic.cleanup();
});
