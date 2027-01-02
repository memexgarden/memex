/**
 * Backend entry (operator command): the migration runner
 * `server/scripts/database/migrate.mjs` on an already migrated database
 * (coverage-plan/backend-only.md, migrations runner: fresh-database-migrates
 * second-run case, concurrent-runners-serialize).
 *
 * Runs against the test namespace's own Postgres with `--migrations-only`, so
 * no login is provisioned. A fresh-database run needs its own namespace
 * (Realtime must create its schema first) and is not covered here.
 */
import { migrationNames } from "../../../../scripts/database/migration-plan.mjs";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import { createTestBackend, type TestBackend } from "../../core/tests/api";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const migrationsDir = path.join(repoRoot, "server/database/migrations");
const runner = path.join(repoRoot, "server/scripts/database/migrate.mjs");

async function runMigrations(
  backend: TestBackend,
  env: Record<string, string> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [
        runner,
        "--migrations-only",
        "--database-url",
        backend.stack.databaseUrl,
      ],
      {
        cwd: repoRoot,
        env: {
          PATH: process.env.PATH ?? "",
          GITHUB_ACTIONS: process.env.GITHUB_ACTIONS,
          GITHUB_WORKSPACE: process.env.GITHUB_WORKSPACE,
          MEMEX_CI_MIGRATION_ORDER: process.env.MEMEX_CI_MIGRATION_ORDER,
          HOME: process.env.HOME ?? "",
          MEMEX_DATABASE_WAIT_TIMEOUT_MS: "10000",
          ...env,
        },
        timeout: 120_000,
      },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as {
      code?: number;
      stdout?: string;
      stderr?: string;
    };
    return {
      code: typeof failed.code === "number" ? failed.code : 1,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

async function ledger(backend: TestBackend) {
  const { rows } = await backend.db.query<{
    filename: string;
    sha256: string;
    applied_at: Date;
  }>(
    "select filename, sha256, applied_at from memex_migrations.ledger order by filename",
  );
  return rows;
}

async function migrationFiles() {
  const names = (await readdir(migrationsDir))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  return Promise.all(
    names.map(async (filename) => ({
      filename,
      sha256: createHash("sha256")
        .update(await readFile(path.join(migrationsDir, filename), "utf8"))
        .digest("hex"),
    })),
  );
}

describe("migration runner", () => {
  it("applies nothing on a migrated database and its ledger matches the migration files", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const files = await migrationFiles();
    const before = await ledger(backend);
    expect(
      before.map(({ filename, sha256 }) => ({ filename, sha256 })),
    ).toEqual(files);

    const run = await runMigrations(backend);
    expect(run.code).toBe(0);
    expect(run.stdout).not.toContain("Applying ");
    expect(run.stdout).toContain(
      `Memex database is current (${files.length} migrations)`,
    );
    expect(await ledger(backend)).toEqual(before);
  });

  it("builds both valid quote indexes before applying the access rule", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const { rows } = await backend.db.query(
      `select indexrelid::regclass::text as name
         from pg_index
        where indrelid = 'public.content_entities'::regclass
          and indexrelid in ('public.content_entities_quote_tweet_idx'::regclass,
                             'public.content_entities_quote_post_idx'::regclass)
          and indisvalid
        order by name`,
    );
    expect(rows).toEqual([
      { name: "content_entities_quote_post_idx" },
      { name: "content_entities_quote_tweet_idx" },
    ]);
    const files = (await ledger(backend))
      .sort((a, b) => a.applied_at.getTime() - b.applied_at.getTime())
      .map((row) => row.filename);
    const indexes = files.findIndex((file) =>
      file.endsWith("_index_quoted_social_posts.sql"),
    );
    expect(indexes).toBeGreaterThanOrEqual(0);
    expect(files[indexes + 1]).toMatch(/_enforce_unowned_content_access\.sql$/);
  });

  it("tells PostgREST to load the schema again", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const listener = await backend.db.connect();
    onTestFinished(() => listener.release(true));
    const signals: (string | undefined)[] = [];
    listener.on("notification", ({ payload }) => signals.push(payload));
    await listener.query("listen pgrst");

    expect((await runMigrations(backend)).code).toBe(0);
    await expect.poll(() => signals).toContain("reload schema");
  });

  it("two runners at once both finish and apply nothing twice", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const before = await ledger(backend);

    const [first, second] = await Promise.all([
      runMigrations(backend),
      runMigrations(backend),
    ]);
    expect([first.code, second.code]).toEqual([0, 0]);
    expect(await ledger(backend)).toEqual(before);
  });

  it("refuses to run when an applied migration file was changed", async () => {
    const backend = await createTestBackend();
    onTestFinished(() => backend.close());
    const before = await ledger(backend);
    const changedDir = await mkdtemp(path.join(tmpdir(), "memex-migrations-"));
    onTestFinished(() => rm(changedDir, { recursive: true, force: true }));
    await cp(migrationsDir, changedDir, { recursive: true });
    const order = migrationNames(migrationsDir);
    const records = order.map((name) => ({
      name,
      sha256: before.find((row) => row.filename === name)!.sha256,
    }));
    const changed = before.at(-1)!.filename;
    const original = await readFile(path.join(changedDir, changed), "utf8");
    await writeFile(path.join(changedDir, changed), `${original}\n-- edited\n`);

    records.find((row) => row.name === changed)!.sha256 = createHash("sha256")
      .update(await readFile(path.join(changedDir, changed)))
      .digest("hex");
    await writeFile(
      path.join(changedDir, "migration-order.json"),
      JSON.stringify(records),
    );
    const run = await runMigrations(backend, {
      MEMEX_MIGRATIONS_DIR: changedDir,
    });
    expect(run.code).not.toBe(0);
    expect(run.stderr).toContain(
      `Applied migration ${changed} was modified after installation`,
    );
    expect(await ledger(backend)).toEqual(before);
  });
});
