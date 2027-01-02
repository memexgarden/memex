import { Effect } from "effect";
import { expect, test } from "vitest";
import { createContentProcessingRunner } from "./content-processing";

function setUp(processWaiting: Effect.Effect<void>) {
  const events: string[] = [];
  const pending: Array<[string, boolean]> = [];
  const runner = createContentProcessingRunner({
    activity: {
      beginWorkCheck: () => () => undefined,
      noteWorkActivity: () => undefined,
      setPendingWork: (name, hasPendingWork) =>
        pending.push([name, hasPendingWork]),
    },
    createLogic: (setPendingWork) => ({
      processWaiting: () =>
        Effect.suspend(() => {
          events.push("start");
          setPendingWork(true);
          return processWaiting;
        }).pipe(
          Effect.onInterrupt(() => Effect.sync(() => events.push("end"))),
        ),
      wake: () => events.push("wake"),
    }),
  });
  return { events, pending, runner };
}

test("one queue starts, wakes for each call and ends with the workers", async () => {
  const { events, pending, runner } = setUp(Effect.never);

  await runner.start();
  await runner.start();
  expect(await runner.run()).toEqual({ accepted: true });
  await runner.stop();

  expect(events).toEqual(["start", "wake", "end"]);
  expect(pending).toEqual([["content-processing", true]]);
});
