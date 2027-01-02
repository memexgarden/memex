import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import type {
  OwnedWorkResult,
  WorkOwnershipServiceInterface,
} from "../../../core/services/types";
import { createUserDataMigrationRunner } from "./user-data-migration";

/** Ownership inside one process, as the advisory locks give it. */
class InMemoryWorkOwnershipService implements WorkOwnershipServiceInterface {
  readonly held = new Set<string>();

  waitUntilFree() {
    return Effect.void;
  }

  hold<A, E, R>(key: string, work: Effect.Effect<A, E, R>) {
    return Effect.suspend(() => {
      this.held.add(key);
      return work;
    }).pipe(Effect.ensuring(Effect.sync(() => this.held.delete(key))));
  }

  runIfFree<A, E, R>(
    key: string,
    work: Effect.Effect<A, E, R>,
  ): Effect.Effect<OwnedWorkResult<A>, unknown, R> {
    return Effect.suspend((): Effect.Effect<OwnedWorkResult<A>, E, R> =>
      this.held.has(key)
        ? Effect.succeed({ acquired: false as const })
        : Effect.map(this.hold(key, work), (result) => ({
            acquired: true as const,
            result,
          })),
    );
  }
}

function setUp() {
  const collected: string[] = [];
  const releases: Array<() => void> = [];
  const errors: unknown[] = [];
  const ownership = new InMemoryWorkOwnershipService();
  const runner = createUserDataMigrationRunner({
    consoleLike: { log() {}, error() {} },
    recovery: { findImportsToResume: () => Effect.succeed([]) },
    reportError: (error) => errors.push(error),
    workOwnership: ownership,
    createCollectionLogic: () =>
      Effect.succeed({
        collect: (importId) =>
          Effect.promise(async () => {
            collected.push(importId);
            await new Promise<void>((resolve) => releases.push(resolve));
            return "collected" as const;
          }),
      }),
  });
  return { runner, collected, releases, errors, ownership };
}

it("starts requested collections next to each other, and owns each one", async () => {
  const { runner, collected, releases, ownership } = setUp();
  runner.startRun("first");
  runner.startRun("second");
  await vi.waitFor(() => expect(releases).toHaveLength(2));
  expect(collected).toEqual(["first", "second"]);
  expect([...ownership.held]).toEqual([
    "user-data-migration:first",
    "user-data-migration:second",
  ]);

  for (const release of releases) release();
  await vi.waitFor(() => expect(ownership.held.size).toBe(0));
});

it("does not report a stop as a failure", async () => {
  const { runner, releases, errors } = setUp();
  runner.startRun("first");
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  await runner.stop();
  runner.startRun("second");
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(releases).toHaveLength(1);
  expect(errors).toEqual([]);
});
