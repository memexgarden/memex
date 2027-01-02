import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

interface RecordedQuery {
  text: string;
  values?: unknown[];
}

function installFakePg(root: string): string {
  const pgDir = path.join(root, "node_modules/pg");
  const logFile = path.join(root, "pg-queries.jsonl");
  mkdirSync(pgDir, { recursive: true });
  writeFileSync(
    path.join(pgDir, "package.json"),
    JSON.stringify({
      name: "pg",
      version: "8.20.0",
      type: "module",
      main: "index.js",
    }),
  );
  writeFileSync(
    path.join(pgDir, "index.js"),
    `import { appendFileSync } from "node:fs";
import process from "node:process";

const logPath = process.env.MEMEX_TEST_PG_LOG;
const failOn = process.env.MEMEX_TEST_PG_FAIL_ON ?? "";
const failRollback = process.env.MEMEX_TEST_PG_FAIL_ROLLBACK === "true";

export class Client {
  async connect() {}
  async end() {}
  async query(text, values) {
    appendFileSync(logPath, JSON.stringify({ text: text.trim(), values }) + "\\n");
    if (failRollback && text.trim().toLowerCase() === "rollback") {
      throw new Error("rollback failed");
    }
    if (failOn && text.includes(failOn)) {
      throw new Error("boom: " + failOn);
    }
    if (text.includes("from memex_migrations.ledger")) {
      return { rows: [] };
    }
    if (text.includes("has_schema")) {
      return { rows: [{ has_schema: false }] };
    }
    if (text.includes("realtime.messages")) {
      return { rows: [{ ready: true }] };
    }
    return { rows: [] };
  }
}
`,
  );
  return logFile;
}

function writeMigrationFixtures(
  migrationsDir: string,
  files: { name: string; sql: string }[],
) {
  mkdirSync(migrationsDir, { recursive: true });
  const order = files.map(({ name, sql }) => {
    writeFileSync(path.join(migrationsDir, name), sql);
    return {
      name,
      sha256: createHash("sha256").update(sql).digest("hex"),
    };
  });
  writeFileSync(
    path.join(migrationsDir, "migration-order.json"),
    JSON.stringify(order, null, 2) + "\n",
  );
}

function readRecordedQueries(logFile: string): RecordedQuery[] {
  if (!existsSync(logFile)) return [];
  return readFileSync(logFile, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RecordedQuery);
}

function runPackagedRunner({
  cwd,
  runnerPath,
  migrationsDir,
  logFile,
  extraEnv = {},
}: {
  cwd: string;
  runnerPath: string;
  migrationsDir: string;
  logFile: string;
  extraEnv?: Record<string, string>;
}) {
  rmSync(logFile, { force: true });
  return spawnSync(
    process.execPath,
    [runnerPath, "--migrations-only", "--database-url", "postgresql://test/db"],
    {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: cwd,
        MEMEX_MIGRATIONS_DIR: migrationsDir,
        MEMEX_DATABASE_WAIT_TIMEOUT_MS: "5000",
        MEMEX_TEST_PG_LOG: logFile,
        ...extraEnv,
      },
    },
  );
}

test("database-copy archive bundles migrate.mjs so it runs with only pg installed", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "memex-db-copy-bundle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const archive = path.join(root, "database-copy.tar.gz");
  execFileSync("sh", ["server/services/database-copy/stage.sh", archive], {
    stdio: "pipe",
  });

  const extracted = path.join(root, "app");
  mkdirSync(extracted, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "-C", extracted], { stdio: "pipe" });

  const pkg = JSON.parse(
    readFileSync(path.join(extracted, "package.json"), "utf8"),
  ) as { dependencies: Record<string, string> };
  assert.deepEqual(Object.keys(pkg.dependencies), ["pg"]);
  assert.equal(existsSync(path.join(extracted, "node_modules/effect")), false);

  const logFile = installFakePg(extracted);
  const migrationsDir = path.join(root, "migrations");
  const first = "20261217120000_baseline.sql";
  const second = `m20261231120000000_${"a".repeat(32)}_concurrent_indexes.sql`;
  writeMigrationFixtures(migrationsDir, [
    { name: first, sql: "create table sample (id int);" },
    {
      name: second,
      sql: [
        "create index concurrently sample_idx_1 on sample (id);",
        "-- memex:separate-query",
        "create index concurrently sample_idx_2 on sample (id);",
      ].join("\n"),
    },
  ]);

  const runnerPath = path.join(
    extracted,
    "server/scripts/database/migrate.mjs",
  );
  const ok = runPackagedRunner({
    cwd: extracted,
    runnerPath,
    migrationsDir,
    logFile,
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Memex database is current \(2 migrations\)/);

  const queries = readRecordedQueries(logFile);
  const firstBegin = queries.findIndex((q) => q.text === "begin");
  assert.ok(firstBegin >= 0, "expected transactional migration to run begin");
  assert.equal(queries[firstBegin + 1]?.text, "create table sample (id int);");
  assert.deepEqual(queries[firstBegin + 2]?.values?.[0], first);
  assert.equal(queries[firstBegin + 3]?.text, "commit");

  const idx1 = queries.findIndex((q) =>
    q.text.includes("create index concurrently sample_idx_1"),
  );
  assert.ok(idx1 > firstBegin + 3, "expected concurrent migration after first");
  assert.equal(
    queries
      .slice(firstBegin + 4)
      .some((q) => q.text === "begin" || q.text === "commit"),
    false,
    "concurrent migration must not use a transaction",
  );
  assert.equal(
    queries[idx1 + 1]?.text,
    "create index concurrently sample_idx_2 on sample (id);",
  );
  assert.deepEqual(queries[idx1 + 2]?.values?.[0], second);

  const failed = runPackagedRunner({
    cwd: extracted,
    runnerPath,
    migrationsDir,
    logFile,
    extraEnv: {
      MEMEX_TEST_PG_FAIL_ON: "create table sample",
      MEMEX_TEST_PG_FAIL_ROLLBACK: "true",
    },
  });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /boom: create table sample/);
  const failedQueries = readRecordedQueries(logFile);
  assert.equal(
    failedQueries.some((q) => q.text === "rollback"),
    true,
    "expected rollback on transactional failure",
  );
  assert.equal(
    failedQueries.some((q) => q.text === "commit"),
    false,
    "failed migration must not commit",
  );
});

test("self-hosted archive bundles migrate.mjs so it runs with only pg installed", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "memex-self-hosted-migrate-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bundle = path.join(root, "bundle");
  const key = path.join(root, "public.pem");
  writeFileSync(
    key,
    generateKeyPairSync("ed25519").publicKey.export({
      type: "spki",
      format: "pem",
    }),
  );
  const { version } = JSON.parse(
    readFileSync("config/release-version.json", "utf8"),
  ) as { version: string };
  execFileSync(
    process.execPath,
    ["scripts/build-tools/build-self-hosting-bundle.mjs"],
    {
      env: {
        ...process.env,
        MEMEX_SELF_HOSTED_BUNDLE_OUT: bundle,
        MEMEX_MIN_EXTENSION_VERSION: version,
        MEMEX_RECOMMENDED_EXTENSION_VERSION: version,
        MEMEX_SCHEMA_VERSION: "0",
        MEMEX_RELEASE_MANIFEST_URL:
          "https://releases.memex.garden/self-hosted/stable.json",
        MEMEX_RELEASE_KEY_ID: "memex-test",
        MEMEX_RELEASE_PUBLIC_KEY_FILE: key,
      },
      stdio: "pipe",
    },
  );
  assert.equal(existsSync(path.join(bundle, "node_modules")), false);

  const logFile = installFakePg(bundle);
  const migrationsDir = path.join(root, "migrations");
  writeMigrationFixtures(migrationsDir, [
    { name: "20261217120000_baseline.sql", sql: "select 1;" },
  ]);

  const result = runPackagedRunner({
    cwd: bundle,
    runnerPath: path.join(bundle, "server/scripts/database/migrate.mjs"),
    migrationsDir,
    logFile,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Memex database is current \(1 migrations\)/);
});
