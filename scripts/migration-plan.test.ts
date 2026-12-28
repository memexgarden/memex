import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import {
  migrationId,
  migrationNames,
  revisionOrder,
  writeMigrationOrder,
} from "../server/scripts/database/migration-plan.mjs";
import { computeStagingStateInputs } from "./deploy/staging-components.mjs";
import { buildStaticServiceComponent } from "./deploy/build-staging-artifacts.mjs";

const folder = "server/database/migrations";
const legacy = "20261228170000_snapshot_40d363a452401063.sql";
const early = `m20261228150000000_${"1".repeat(32)}_search.sql`;
const late = `m20261228151000000_${"2".repeat(32)}_links.sql`;
const generator = join(import.meta.dirname, "dev/new-sql-migration.mjs");
const check = join(import.meta.dirname, "checks/check-sql-migrations.ts");

function repository(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), "migration-order-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "source");
  const dir = join(root, folder);
  mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const add = (file: string) => {
    writeFileSync(join(dir, file), "select 1;\n");
    git("add", folder);
    git("commit", "-qm", file);
  };
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  add(legacy);
  const base = git("rev-parse", "HEAD");
  const validate = (ref: string) =>
    spawnSync(process.execPath, [check, "--base", ref], {
      cwd: root,
      encoding: "utf8",
    });
  return { temp, root, dir, git, add, base, validate };
}

test("two branches can generate the same description from the same clock", (t) => {
  const { root, dir, git, base, temp } = repository(t);
  const clock = join(temp, "clock.mjs");
  writeFileSync(
    clock,
    `globalThis.Date = class extends Date {
    constructor(value = "2026-12-28T15:00:00.000Z") { super(value); }
  };`,
  );
  const create = () =>
    basename(
      execFileSync(
        process.execPath,
        ["--import", clock, generator, "search_index"],
        {
          cwd: root,
          encoding: "utf8",
        },
      ).trim(),
    );
  git("switch", "-qc", "one");
  const first = create();
  git("add", folder);
  git("commit", "-qm", "first");
  git("switch", "-qc", "two", base);
  const second = create();
  assert.equal(first.slice(0, 18), second.slice(0, 18));
  const next = create();
  assert.ok(next > second);
  assert.deepEqual(migrationNames(dir), [legacy, second, next]);
  assert.ok(migrationId(first));
  assert.ok(migrationId(second));
  assert.notEqual(migrationId(first), migrationId(second));
  assert.equal(readFileSync(join(dir, second), "utf8"), "");
  assert.notEqual(
    spawnSync(process.execPath, [generator, "../escape"], { cwd: root }).status,
    0,
  );
});

for (const [first, second] of [
  [late, early],
  [early, late],
] as const) {
  test(`integrate ${first} first and ship the same order without Git`, (t) => {
    const { temp, root, dir, git, add, base, validate } = repository(t);
    git("switch", "-qc", "first");
    add(first);
    git("switch", "-qc", "second", base);
    add(second);
    git("switch", "-q", "main");
    git("merge", "--no-ff", "-qm", "First PR", "first");
    const before = git("rev-parse", "HEAD");
    git("merge", "--no-ff", "-qm", "Second PR", "second");
    const order = [legacy, first, second];
    assert.deepEqual(revisionOrder(root, before), [legacy, first]);
    assert.deepEqual(migrationNames(dir), order);
    assert.deepEqual(revisionOrder(root, "HEAD"), order);
    const result = validate(before);
    assert.equal(result.status, 0, result.stderr);

    const out = join(temp, "artifact");
    cpSync(dir, out, { recursive: true });
    assert.throws(() => migrationNames(out), /Missing migration-order/);
    writeMigrationOrder(root, out);
    assert.deepEqual(migrationNames(out), order);
    const file = join(out, "migration-order.json");
    const records = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify([records[0], records[1], records[1]]));
    assert.throws(() => migrationNames(out), /exactly once/);
    writeMigrationOrder(root, out);
    writeFileSync(join(out, first), "select 2;");
    assert.throws(() => migrationNames(out), /package changed/);
    rmSync(join(out, first));
    assert.throws(() => writeMigrationOrder(root, out, true), /exactly once/);

    const clone = join(temp, "shallow");
    git("clone", "-q", "--depth=1", `file://${root}`, clone);
    assert.throws(
      () => revisionOrder(clone, "HEAD"),
      /Incomplete migration history/,
    );
    const plan = pathToFileURL(
      join(
        import.meta.dirname,
        "../server/scripts/database/migration-plan.mjs",
      ),
    ).href;
    const shallow = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { migrationNames } from ${JSON.stringify(plan)};
      console.log(JSON.stringify(migrationNames("${folder}")));`,
      ],
      {
        cwd: clone,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_ACTIONS: "true",
          GITHUB_WORKSPACE: clone,
          MEMEX_CI_MIGRATION_ORDER: JSON.stringify(order),
        },
      },
    );
    assert.deepEqual(JSON.parse(shallow), order);
  });
}

test("one PR forms one batch even if its files were committed in reverse", (t) => {
  const { root, git, add } = repository(t);
  git("switch", "-qc", "feature");
  add(late);
  add(early);
  git("switch", "-q", "--detach", "HEAD");
  assert.deepEqual(revisionOrder(root), [legacy, early, late]);
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "One PR", "feature");
  assert.deepEqual(revisionOrder(root), [legacy, early, late]);
});

test("a merge of main into a feature keeps existing migrations ahead of its own", (t) => {
  const { root, git, add, dir, temp } = repository(t);
  git("switch", "-qc", "feature");
  add(early);
  git("switch", "-q", "main");
  add(late);
  git("switch", "-q", "feature");
  git("merge", "--no-ff", "-qm", "Update from main", "main");
  assert.deepEqual(revisionOrder(root), [legacy, late, early]);
  git("switch", "-q", "--detach", "HEAD");
  const out = join(temp, "detached");
  cpSync(dir, out, { recursive: true });
  writeMigrationOrder(root, out);
  assert.deepEqual(migrationNames(out), [legacy, late, early]);
});

test("a detached release retains merge order when origin/main predates both merges", (t) => {
  const { root, git, add, base } = repository(t);
  git("remote", "add", "origin", ".");
  git("update-ref", "refs/remotes/origin/main", base);
  for (const [branch, file] of [
    ["links", late],
    ["search", early],
  ] as const) {
    git("switch", "-qc", branch);
    add(file);
    git("switch", "-q", "main");
    git("merge", "--no-ff", "-qm", branch, branch);
  }
  git("tag", "release");
  git("switch", "-q", "--detach", "release");
  assert.deepEqual(revisionOrder(root), [legacy, late, early]);
  const first = `m20261228152000000_${"3".repeat(32)}_first.sql`;
  const second = `m20261228153000000_${"4".repeat(32)}_second.sql`;
  add(second);
  add(first);
  assert.deepEqual(revisionOrder(root), [legacy, late, early, first, second]);
});

test("a fork uses upstream history and refuses to guess when the base is absent", (t) => {
  const { root, git, add, base } = repository(t);
  add(late);
  add(early);
  git("switch", "-qc", "feature");
  git("remote", "add", "origin", ".");
  git("update-ref", "refs/remotes/origin/main", base);
  git("remote", "add", "upstream", ".");
  assert.throws(
    () => revisionOrder(root),
    /Missing refs\/remotes\/upstream\/main/,
  );
  git("update-ref", "refs/remotes/upstream/main", "main");
  assert.deepEqual(revisionOrder(root), [legacy, late, early]);
  git("remote", "remove", "upstream");
  git("remote", "remove", "origin");
  git("branch", "-d", "main");
  assert.throws(() => revisionOrder(root), /Missing refs\/heads\/main/);
});

test("reject reused IDs and timestamp-only additions after the switch", (t) => {
  const { dir, git, add, validate } = repository(t);
  add(late);
  const base = git("rev-parse", "HEAD");
  const copy = join(dir, late.replace("links", "copy"));
  writeFileSync(copy, "select 2;");
  assert.match(validate(base).stderr, /Duplicate migration ID/);
  rmSync(copy);
  add("20261230120000_new.sql");
  assert.match(validate(base).stderr, /needs a migration ID/);
});

test("identical SQL files in different integration orders use different release caches", async (t) => {
  const { root, git, add } = repository(t);
  for (const file of [
    "package.json",
    "client/package.json",
    "server/functions/functions.json",
  ]) {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "{}");
    git("add", file);
  }
  git("commit", "-qm", "Build inputs");
  const base = git("rev-parse", "HEAD");
  add(early);
  add(late);
  git("switch", "-qc", "reversed", base);
  add(late);
  add(early);
  assert.equal(git("diff", "--name-only", "main", "reversed"), "");
  const hashes = async (ref: string) =>
    (await computeStagingStateInputs({ repoRoot: root, ref })).componentHashes;
  const forward = await hashes("main");
  const reversed = await hashes("reversed");
  assert.notEqual(forward.migrations, reversed.migrations);
  assert.equal(forward.runtime, reversed.runtime);
});

test("the staging package contains all SQL in deployment order", async (t) => {
  const out = mkdtempSync(join(tmpdir(), "migration-stage-"));
  t.after(() => rmSync(out, { force: true, recursive: true }));
  await buildStaticServiceComponent("migrations", out);
  assert.ok(
    readFileSync(join(out, "migration-order.json"), "utf8").includes(legacy),
  );
  assert.deepEqual(
    migrationNames(out),
    migrationNames(join(import.meta.dirname, "..", folder)),
  );
});
