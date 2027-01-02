import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createRunTestsHarness, dispatcherEnv } from "./app-shards-fixture.ts";

test("a selection runs only its files, with their full paths", (t) => {
  const { entry, dispatchWithEnv } = createRunTestsHarness(t);
  const run = (tests: string[], job: string, ...args: string[]) =>
    dispatchWithEnv(
      {
        ...dispatcherEnv(),
        CI: "true",
        MEMEX_SELECTED_TESTS: JSON.stringify(tests),
      },
      job,
      ...args,
    ).filter(([name]) => name !== "install-service-dependencies");
  const root = realpathSync(process.cwd());
  const tracked = execFileSync("git", ["ls-files", "--", "*.test.ts"], {
    encoding: "utf8",
  }).split("\n");
  const first = (folder: string) =>
    tracked.find((file) => file.startsWith(folder))!;

  const client = first("client/src/");
  assert.deepEqual(run([client], "app", "--shard=client-1/1"), [
    [
      "run",
      "test:ext",
      "--fileParallelism",
      "--maxWorkers=4",
      "--shard=1/1",
      join(root, client),
    ],
  ]);
  // A suite without a selected file does not start, because Vitest would run
  // all of its files without a filter.
  const provider = first("server/services/railway/provider-runtime/src/");
  assert.deepEqual(run([provider], "app", "--shard=mobile-provider"), [
    [
      "--filter",
      "memex-provider-runtime",
      "run",
      "test",
      "--shard=1/1",
      join(root, provider),
    ],
  ]);
  const serial =
    "server/src/features/search/logic/failed-search-updates.test.ts";
  const backend = run([serial], "app", "--shard=backend-1/1");
  assert.equal(backend.length, 3);
  for (const [index, project] of ["backend", "backend-serial"].entries()) {
    const command = backend[index + 1]!;
    assert.ok(command.includes(`--project=${project}`));
    assert.ok(command.includes("--passWithNoTests"));
    assert.deepEqual(
      command.filter((argument) => argument.endsWith(".test.ts")),
      [serial.slice("server/".length)],
    );
  }
  const scenario = "testing/e2e/scenarios/auth/sign-up.e2e.ts";
  assert.deepEqual(run([scenario], "browser", "--shard=1/1").at(-1)?.slice(3), [
    "--as-is",
    scenario,
  ]);

  // Vitest passes without a word when a filter matches nothing beside others.
  for (const [tests, shard] of [
    [["client/src/gone.test.ts"], "client-1/1"],
    [[provider], "client-1/1"],
    [[], "client-1/1"],
    [[client], "client-2/1"],
  ] as const) {
    assert.throws(() =>
      execFileSync(process.execPath, [entry, "app", `--shard=${shard}`], {
        stdio: "pipe",
        env: {
          ...dispatcherEnv(),
          CI: "true",
          MEMEX_SELECTED_TESTS: JSON.stringify(tests),
        },
      }),
    );
  }
});
