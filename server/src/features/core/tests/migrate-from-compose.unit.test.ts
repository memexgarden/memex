import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect } from "effect";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  assertMovableSource,
  composeCommand,
  stopsWriters,
  withSettingsRestored,
  withStoppedWriters,
} from "../../../../launcher/migrate-from-compose-source.mjs";
import { BASELINE } from "../../../../scripts/database/migration-plan.mjs";
import { REPO_ROOT } from "../../self-hosting/runtime/test-core-modules";

afterEach(() => vi.unstubAllEnvs());

/** An old installation whose `docker` answers with its running services. */
async function createOldInstall(running: string[]) {
  const root = await mkdtemp(path.join(tmpdir(), "memex-compose-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  const calls = path.join(root, "calls");
  await mkdir(bin);
  await writeFile(path.join(root, "docker-compose.yml"), "services: {}\n");
  await writeFile(
    path.join(bin, "docker"),
    `#!/bin/sh
shift 3
if [ "$1" = ps ]; then printf '%s\\n' ${running.join(" ")}; else echo "$*" >> '${calls}'; fi
`,
  );
  await chmod(path.join(bin, "docker"), 0o755);
  vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
  return {
    root,
    compose: composeCommand(root),
    calls: async () =>
      existsSync(calls)
        ? (await readFile(calls, "utf8")).trimEnd().split("\n")
        : [],
  };
}

const log = () => {};
const RUNNING = ["db", "memex-server", "object-storage", "memex-workers"];

it("copies while every service that can write is stopped", async () => {
  const { compose, calls } = await createOldInstall(RUNNING);

  const seen = await Effect.runPromise(
    withStoppedWriters(compose, log, Effect.promise(calls)),
  );

  expect(seen).toEqual(["stop memex-server memex-workers"]);
  expect(await calls()).toEqual(seen);
});

it("starts the stopped services again after a failed copy", async () => {
  const { compose, calls } = await createOldInstall(RUNNING);

  await expect(
    Effect.runPromise(
      withStoppedWriters(compose, log, Effect.fail(new Error("Disk is full"))),
    ),
  ).rejects.toThrow("Disk is full");

  expect(await calls()).toEqual([
    "stop memex-server memex-workers",
    "start memex-server memex-workers",
  ]);
});

it("asks for a confirmation when it does not stop the services", () => {
  const source = {
    composeDir: "/old",
    sourceDbUrl: null,
    skipComposeDown: false,
    writersStopped: false,
  };
  const database = { ...source, sourceDbUrl: "postgresql://old/memex" };

  expect(stopsWriters(source)).toBe(true);
  expect(() => stopsWriters({ ...source, skipComposeDown: true })).toThrow(
    "--writers-stopped",
  );
  expect(() => stopsWriters(database)).toThrow("--writers-stopped");
  expect(stopsWriters({ ...database, writersStopped: true })).toBe(false);
});

it("puts the earlier settings back after a failed move", async () => {
  const { root } = await createOldInstall([]);
  const kept = path.join(root, "memex.env");
  const added = path.join(root, "credentials.json");
  await writeFile(kept, "JWT_SECRET=earlier\n");
  const move = Effect.promise(async () => {
    await writeFile(kept, "JWT_SECRET=new\n");
    await writeFile(added, "{}");
  });

  await expect(
    Effect.runPromise(
      withSettingsRestored(
        [kept, added],
        log,
        Effect.andThen(move, Effect.fail(new Error("Restore failed"))),
      ),
    ),
  ).rejects.toThrow("Restore failed");
  expect(await readFile(kept, "utf8")).toBe("JWT_SECRET=earlier\n");
  expect(existsSync(added)).toBe(false);

  await Effect.runPromise(withSettingsRestored([kept, added], log, move));
  expect(await readFile(kept, "utf8")).toBe("JWT_SECRET=new\n");
});

it.each([
  ["no ledger", ["f"], "before the 2026-11-27 baseline"],
  ["an empty ledger", ["t", "[]"], "before the 2026-11-27 baseline"],
  [
    "an unfinished release",
    ["t", '[["20261201000000_first.sql","0"]]'],
    "has not finished the migrations",
  ],
])(
  "refuses a source with %s before the copy",
  async (_name, answers, message) => {
    const replies = [...answers];
    await expect(
      Effect.runPromise(
        assertMovableSource({
          repoRoot: REPO_ROOT,
          query: () => Effect.succeed(`${replies.shift()}\n`),
        }),
      ),
    ).rejects.toThrow(message);
  },
);

it("accepts a source with the baseline", async () => {
  const replies = ["t", JSON.stringify([[BASELINE, "0"]])];
  await Effect.runPromise(
    assertMovableSource({
      repoRoot: REPO_ROOT,
      query: () => Effect.succeed(`${replies.shift()}\n`),
    }),
  );
  expect(replies).toEqual([]);
});
