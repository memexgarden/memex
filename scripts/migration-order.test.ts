import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  newMigrations,
  orderProblem,
  readSnapshot,
  type OrderPage,
} from "./migration-order.ts";
import { git, pullRequest, setup } from "./pr-ship-fixture.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const DIRECTORY = "server/database/migrations";

// Public PR #704 on 28 December 2026: the last migrations of `main` when the
// PR entered the queue (8c80db3bdd), and those of the PR (07b817ddc3).
const SHARED = "20261228140000_reload_schema_for_price_catalog.sql";
const KEEP = "20261228151000_keep_v1_links_on_the_import.sql";
const GRANT = "20261228150000_grant_direct_pg_search_backlinks_and_chunks.sql";
const FIXED = "20261228153500_grant_direct_pg_search_backlinks_and_chunks.sql";
const blobs = {
  [SHARED]: "3b08ebf7798a1912a7dc919c5e0eab43ab7e4b21",
  [KEEP]: "52ea0c691a0e35d35895ec65a2a5b38dbc951c48",
  [GRANT]: "c2397e18838306634ae49c6a8281ad6833b72210",
  [FIXED]: "c2397e18838306634ae49c6a8281ad6833b72210",
};
type Name = keyof typeof blobs;
const main = "8c80db3bddff77efa57933a23b6ec0ff5e155386";
const head = "07b817ddc377ce1f7c35229494391298f428cc1e";
const select = (...names: Name[]) =>
  new Map(names.map((name) => [name as string, blobs[name]!]));
const entry = (number: number, position: number, ...names: Name[]) => ({
  number,
  head: number === 704 ? head : String(number).repeat(10),
  position,
  migrations: select(SHARED, ...names),
});
const problem = (
  added: Name,
  queue: ReturnType<typeof entry>[] = [],
  onMain: Name[] = [SHARED],
) =>
  orderProblem({
    added: select(added),
    head,
    number: 704,
    snapshot: { main: select(...onMain), queue },
  });

test("refuses the migration of PR #704 and accepts its new name", () => {
  assert.match(
    problem(GRANT, [], [SHARED, KEEP])!,
    new RegExp(`${GRANT} sorts before ${KEEP} of main`),
  );
  assert.equal(problem(FIXED, [], [SHARED, KEEP]), undefined);
});

test("compares with each PR ahead, and with none behind", () => {
  const ahead = [entry(705, 1, KEEP), entry(712, 2)];
  assert.match(problem(GRANT, ahead)!, /of PR #705, which is ahead/);
  assert.equal(problem(FIXED, ahead), undefined);
  // The own entry has the same file, which does not make it an old one.
  const own = entry(704, 1, GRANT);
  assert.equal(problem(GRANT, [own, entry(705, 2, KEEP)]), undefined);
  assert.match(problem(GRANT, [entry(705, 0, KEEP), own])!, /PR #705/);
  // A new commit loses that place and enters behind the others.
  assert.match(
    problem(GRANT, [{ ...own, head: main }, entry(705, 2, KEEP)])!,
    /PR #705/,
  );
});

test("a file that main or a PR ahead has already is not new, except with other content", () => {
  assert.equal(problem(GRANT, [], [SHARED, GRANT, KEEP]), undefined);
  assert.equal(problem(GRANT, [entry(705, 1, GRANT, KEEP)]), undefined);
  const other = entry(705, 1);
  other.migrations.set(GRANT, blobs[KEEP]!);
  assert.match(problem(GRANT, [other])!, /different content in PR #705/);
});

const commit = (oid: string, ...names: Name[]) => ({
  oid,
  file: {
    object: {
      entries: names.map((name) => ({ name, oid: blobs[name]!, type: "blob" })),
    },
  },
});
function page({
  numbers,
  total,
  next = null,
  oid = main,
}: {
  numbers: number[];
  total: number;
  next?: string | null;
  oid?: string;
}): OrderPage {
  return {
    repository: {
      ref: { target: commit(oid, SHARED) },
      mergeQueue: {
        entries: {
          totalCount: total,
          pageInfo: { hasNextPage: next !== null, endCursor: next },
          nodes: numbers.map((number) => ({
            position: number,
            pullRequest: {
              number,
              headRefOid: String(number),
              commits: { nodes: [{ commit: commit(String(number), KEEP) }] },
            },
          })),
        },
      },
    },
  };
}
function pages(...answers: (OrderPage | Error)[]) {
  const cursors: (string | null)[] = [];
  const read = (after: string | null) => {
    const answer = answers[Math.min(cursors.length, answers.length - 1)]!;
    cursors.push(after);
    if (answer instanceof Error) {
      throw answer;
    }
    return answer;
  };
  return { cursors, read };
}

test("reads each page of the queue", () => {
  const { cursors, read } = pages(
    page({ numbers: [1, 2], total: 3, next: "two" }),
    page({ numbers: [3], total: 3 }),
  );
  const { queue } = readSnapshot(read);
  assert.deepEqual(cursors, [null, "two"]);
  assert.deepEqual(
    queue.map(({ number }) => number),
    [1, 2, 3],
  );
  assert.ok(queue[2]!.migrations.has(KEEP));
});

test("starts again when main or the queue moves between two pages", () => {
  const first = page({ numbers: [1, 2], total: 3, next: "two" });
  for (const moved of [
    page({ numbers: [3], total: 3, oid: head }),
    page({ numbers: [], total: 3 }),
  ]) {
    const { cursors, read } = pages(
      first,
      moved,
      page({ numbers: [3], total: 1 }),
    );
    assert.deepEqual(
      readSnapshot(read).queue.map(({ number }) => number),
      [3],
    );
    assert.deepEqual(cursors, [null, "two", null]);
  }
});

test("fails without a complete answer, and accepts a repository without a queue", () => {
  const offline = pages(new Error("offline"));
  assert.throws(() => readSnapshot(offline.read), /offline/);
  assert.deepEqual(offline.cursors, [null]);
  assert.throws(
    () => readSnapshot(pages(page({ numbers: [1], total: 2 })).read),
    /changed during its read/,
  );
  const pushed = page({ numbers: [1], total: 1 });
  pushed.repository.mergeQueue!.entries.nodes[0]!.pullRequest!.headRefOid =
    head;
  assert.throws(() => readSnapshot(pages(pushed).read), /does not show/);
  const noMain = page({ numbers: [], total: 0 });
  noMain.repository.ref = null;
  assert.throws(() => readSnapshot(pages(noMain).read), /no main branch/);
  const fork = page({ numbers: [], total: 0 });
  fork.repository.mergeQueue = null;
  const { main: onMain, queue } = readSnapshot(pages(fork).read);
  assert.deepEqual([...onMain.keys()], [SHARED]);
  assert.deepEqual(queue, []);
});

for (const step of ["ship-all", "push-all", "ship", "push"]) {
  test(`${step} stops before the reviews and the push when main got a later migration`, (t) => {
    const x = setup(t);
    const add = (root: string, name: string) => {
      mkdirSync(path.join(root, DIRECTORY), { recursive: true });
      cpSync(
        path.join(repoRoot, DIRECTORY, name === GRANT ? FIXED : name),
        path.join(root, DIRECTORY, name),
      );
      git(root, "add", ".");
      git(root, "commit", "-m", `Add ${name}`);
    };
    for (const file of [
      "memex-draft-ci-checks.ts",
      "memex-merge-queue.ts",
      "migration-order.ts",
      "../server/scripts/database/migration-plan.mjs",
      "queued-review.ts",
      "agent-review-shared.ts",
      "agent-review-constants.ts",
      "dev/release.mjs",
      "dev/release-timing.mjs",
    ]) {
      cpSync(
        path.join(repoRoot, "scripts", file),
        path.join(x.root, "scripts", file),
      );
    }
    writeFileSync(
      path.join(x.root, "scripts/dev/local-mobile-review.mjs"),
      'console.log("MOBILE REVIEW");\nprocess.exit(7);\n',
    );
    git(x.root, "add", ".");
    git(x.root, "commit", "-m", "Add the release scripts");

    const calls = path.join(x.root, "../calls");
    const gh = path.join(x.root, "../bin/gh");
    renameSync(gh, `${gh}-base`);
    writeFileSync(
      gh,
      `#!/bin/sh
case "$*" in
  *" graphql "*)
    # Like gh --input -, consume the request before closing the pipe.
    cat >/dev/null
    echo "gh graphql" >> "$CALLS"
    [ -n "$GRAPHQL" ] || { echo offline >&2; exit 1; }
    printf "%s" "$GRAPHQL"
    ;;
  *) exec "$0-base" "$@";;
esac
`,
      { mode: 0o755 },
    );
    const release = (online = true) => {
      rmSync(calls, { force: true });
      const entries = git(x.origin, "ls-tree", "-r", "main")
        .split("\n")
        .filter((line) => line.includes(DIRECTORY))
        .map((line) => {
          const [details = "", file = ""] = line.split("\t");
          const [, type = "", oid = ""] = details.split(" ");
          return { name: path.posix.basename(file), oid, type };
        });
      const answer = {
        data: {
          repository: {
            ref: {
              target: {
                oid: git(x.origin, "rev-parse", "main"),
                file: { object: { entries } },
              },
            },
            mergeQueue: null,
          },
        },
      };
      const result = spawnSync(
        process.execPath,
        ["scripts/dev/release.mjs", step],
        {
          cwd: x.root,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${path.dirname(gh)}${path.delimiter}${process.env.PATH}`,
            CALLS: calls,
            PULLS: pullRequest(false, git(x.root, "rev-parse", "HEAD")),
            GRAPHQL: online ? JSON.stringify(answer) : "",
            FAIL_RUN: "run ci:local:affected",
          },
        },
      );
      return { status: result.status, output: result.stdout + result.stderr };
    };
    const asked = () => x.calls().includes("graphql");
    // The next step of each command: affected checks, or pr-ready's checks.
    const next = /Failure in run ci:local:affected|Run the review/;

    const without = release();
    assert.match(without.output, next);
    assert.doesNotMatch(without.output, /MOBILE REVIEW/);
    assert.equal(asked(), false, "no migration, so no network");

    add(x.root, GRANT);
    assert.match(release().output, next, "nothing later on main");
    assert.equal(asked(), true);

    // The local origin/main does not have this commit.
    add(x.upstream, KEEP);
    git(x.upstream, "push", "origin", "main");
    const late = release();
    assert.equal(late.status, 1, late.output);
    assert.match(
      late.output,
      new RegExp(`${GRANT} sorts before ${KEEP} of main`),
    );
    assert.doesNotMatch(late.output, next);
    assert.equal(git(x.origin, "for-each-ref", "refs/heads/feature/trial"), "");

    const offline = release(false);
    assert.equal(offline.status, 1, offline.output);
    assert.match(offline.output, /order could not be checked[^]*offline/);
    assert.doesNotMatch(offline.output, next);

    git(x.root, "mv", `${DIRECTORY}/${GRANT}`, `${DIRECTORY}/${FIXED}`);
    git(x.root, "commit", "-m", "Move the migration");
    assert.match(release().output, next);
  });
}

test("finds new migrations with an old origin/main, and fetches an unknown commit", (t) => {
  const x = setup(t);
  mkdirSync(path.join(x.upstream, DIRECTORY), { recursive: true });
  const files = { [SHARED]: "select 1;\n", "notes.md": "No migration.\n" };
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(path.join(x.upstream, DIRECTORY, name), text);
  }
  git(x.upstream, "add", ".");
  git(x.upstream, "commit", "-m", "Add a migration");
  git(x.upstream, "push", "origin", "main");
  const pushed = git(x.upstream, "rev-parse", "HEAD");
  assert.deepEqual([...newMigrations(x.root, pushed).keys()], [SHARED]);
  git(x.root, "fetch", "origin", "main");
  assert.equal(newMigrations(x.root, pushed).size, 0);
  assert.throws(() => newMigrations(x.root, "f".repeat(40)), /could not fetch/);
});

test("the queue accepts a migration created earlier and rejects an ID collision", () => {
  const previous = `m20261228151000000_${"a".repeat(32)}_links.sql`;
  const added = `m20261228150000000_${"b".repeat(32)}_search.sql`;
  const ahead = entry(705, 1);
  ahead.migrations.set(previous, blobs[KEEP]);
  const check = () =>
    orderProblem({
      added: new Map([[added, blobs[GRANT]]]),
      head,
      number: 704,
      snapshot: { main: select(SHARED), queue: [ahead] },
    });
  assert.equal(check(), undefined);
  ahead.migrations.set(added.replace("search", "other"), blobs[KEEP]);
  assert.match(check()!, /reuses a migration ID/);
});
