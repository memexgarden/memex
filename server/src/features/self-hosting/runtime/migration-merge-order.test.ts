import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, onTestFinished, test } from "vitest";
import { REPO_ROOT } from "./test-core-modules";
import { startPostgres } from "./test-postgres";

const execute = promisify(execFile);
const runner = join(REPO_ROOT, "server/scripts/database/migrate.mjs");
const base = "20261217120000_baseline.sql";
const early = `m20261228150000000_${"1".repeat(32)}_search.sql`;
const late = `m20261228151000000_${"2".repeat(32)}_links.sql`;
const statements: Record<string, string> = {
  [base]: "create table applied (id serial primary key, migration text);",
  [early]: "insert into applied(migration) values ('search');",
  [late]: "insert into applied(migration) values ('links');",
};

async function build(names: string[]) {
  const dir = await mkdtemp(join(tmpdir(), "migration-bundle-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const order = [];
  for (const name of names) {
    const sql = statements[name]!;
    await writeFile(join(dir, name), sql);
    order.push({
      name,
      sha256: createHash("sha256").update(sql).digest("hex"),
    });
  }
  await writeFile(join(dir, "migration-order.json"), JSON.stringify(order));
  return dir;
}

test("fresh installs and upgrades run the same SQL once in either merge order", async () => {
  const postgres = await startPostgres();
  onTestFinished(() => postgres.stop());
  const install = async () => {
    const db = await postgres.createDatabase();
    // The runner waits for Realtime to create this table before the baseline.
    await db.query(
      "create schema realtime; create table realtime.messages (id int)",
    );
    const url = `postgresql://postgres@127.0.0.1:${db.env.POSTGRES_PORT}/${db.env.POSTGRES_DB}`;
    return {
      run: (dir: string) =>
        execute(process.execPath, [runner, "--migrations-only"], {
          env: {
            MEMEX_DATABASE_URL: url,
            MEMEX_MIGRATIONS_DIR: dir,
            MEMEX_DATABASE_WAIT_TIMEOUT_MS: "5000",
          },
          timeout: 10000,
        }),
      applied: () =>
        db.query("select string_agg(migration, ',' order by id) from applied"),
    };
  };
  for (const [first, second, expected] of [
    [late, early, "links,search"],
    [early, late, "search,links"],
  ] as const) {
    const fresh = await install();
    const upgrade = await install();
    const full = await build([base, first, second]);
    const partial = await build([base, first]);
    await fresh.run(full);
    await upgrade.run(partial);
    const wrong = await build([base, second, first]);
    await expect(upgrade.run(wrong)).rejects.toThrow(/history diverged/);
    await upgrade.run(full);
    expect((await upgrade.run(full)).stdout).not.toContain("Applying");
    await expect(upgrade.run(wrong)).rejects.toThrow(/history diverged/);
    expect(await fresh.applied()).toBe(expected);
    expect(await upgrade.applied()).toBe(expected);
    await expect(upgrade.run(partial)).rejects.toThrow(
      /Missing applied migration/,
    );
  }
}, 60000);
