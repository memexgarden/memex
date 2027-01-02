import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { assertSafeLocalReset } from "../../../../launcher/local-reset-safety.mjs";

it("resets a linked launcher home, but no data that links out of it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "memex-reset-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const other = path.join(root, "other-database");
  await mkdir(path.join(home, "data"), { recursive: true });
  await mkdir(path.join(other, "pgdata"), { recursive: true });
  await symlink(home, path.join(root, "linked-home"));
  await symlink(other, path.join(home, "data/postgres"));
  const reset = (homeDir: string, data: string) => () =>
    assertSafeLocalReset({
      mode: "local",
      pgHost: "127.0.0.1",
      superuserDatabaseUrl: "postgresql://postgres@127.0.0.1:54322/postgres",
      homeDir: path.join(root, homeDir),
      pgDataDir: path.join(root, homeDir, data),
    });

  // The data folder does not exist before the first start.
  expect(reset("home", "data/new/pgdata")).not.toThrow();
  expect(reset("linked-home", "data/new/pgdata")).not.toThrow();
  expect(reset("home", "data/postgres/pgdata")).toThrow(
    "outside launcher home",
  );
});
