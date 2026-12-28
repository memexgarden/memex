// Compares the new SQL migrations of a branch with the latest `main` and with
// the pull requests ahead of it in the merge queue. `check:migrations` cannot
// see either: it compares with the base that the checkout already has. PR #704
// passed it, and then failed in the queue because `main` had a later file.
//
// A branch without a new migration needs no network.
import { migrationId } from "../server/scripts/database/migration-plan.mjs";
import { git } from "./template-files.ts";

const DIRECTORY = "server/database/migrations";
const READS = 3;

/** The Git blob of each `.sql` file, by file name. */
export type Migrations = Map<string, string>;

interface CommitFiles {
  oid: string;
  file: {
    object: {
      entries?: { name: string; oid: string; type: string }[];
    } | null;
  } | null;
}

export interface OrderPage {
  repository: {
    ref: { target: CommitFiles } | null;
    mergeQueue: {
      entries: {
        totalCount: number;
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
        nodes: {
          position: number;
          pullRequest: {
            number: number;
            headRefOid: string;
            commits: { nodes: { commit: CommitFiles }[] };
          } | null;
        }[];
      };
    } | null;
  };
}

interface QueuedPull {
  number: number;
  head: string;
  position: number;
  migrations: Migrations;
}

export interface Snapshot {
  main: Migrations;
  queue: QueuedPull[];
}

export type ReadPage = (after: string | null) => OrderPage;

const files = `oid file(path: "${DIRECTORY}") {
  object { ... on Tree { entries { name oid type } } }
}`;

// One query, so that a pull request that merges is in `main` or in the queue.
export const ORDER_QUERY = `query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: "refs/heads/main") { target { ... on Commit { ${files} } } }
    mergeQueue(branch: "main") {
      entries(first: 100, after: $after) {
        totalCount
        pageInfo { hasNextPage endCursor }
        nodes {
          position
          pullRequest {
            number headRefOid
            commits(last: 1) { nodes { commit { ${files} } } }
          }
        }
      }
    }
  }
}`;

const migrationsOf = ({ file }: CommitFiles): Migrations =>
  new Map(
    (file?.object?.entries ?? [])
      .filter(({ name, type }) => type === "blob" && name.endsWith(".sql"))
      .map(({ name, oid }) => [name, oid]),
  );

function localMigrations(root: string, commit: string): Migrations {
  const { stdout } = git({
    root,
    args: ["ls-tree", "-z", commit, "--", `${DIRECTORY}/`],
  });
  return new Map(
    stdout
      .split("\0")
      .filter((entry) => entry.endsWith(".sql"))
      .map((entry) => {
        const [details = "", file = ""] = entry.split("\t");
        return [
          file.slice(DIRECTORY.length + 1),
          details.split(" ")[2] ?? "",
        ] as const;
      }),
  );
}

/**
 * The migrations of `head` that its branch point with the local `origin/main`
 * is without. An old `origin/main` gives too many, never too few, and the
 * comparison with the latest `main` removes them again.
 */
export function newMigrations(root: string, head: string): Migrations {
  const known = git({
    root,
    args: ["cat-file", "-e", `${head}^{commit}`],
    allowFailure: true,
  });
  if (known.status !== 0) {
    const fetched = git({
      root,
      args: ["fetch", "--quiet", "--no-tags", "origin", head],
      allowFailure: true,
    });
    if (fetched.status !== 0) {
      throw new Error(`git could not fetch ${head}: ${fetched.stderr}`);
    }
  }
  const migrations = localMigrations(root, head);
  if (migrations.size === 0) {
    return migrations;
  }
  const base = git({
    root,
    args: ["merge-base", head, "refs/remotes/origin/main"],
    allowFailure: true,
  });
  if (base.status === 0) {
    for (const name of localMigrations(root, base.stdout).keys()) {
      migrations.delete(name);
    }
  }
  return migrations;
}

class SnapshotChanged extends Error {}

function readOnce(readPage: ReadPage): Snapshot {
  const queue = new Map<number, QueuedPull>();
  let main: CommitFiles | undefined;
  let after: string | null = null;
  for (;;) {
    const page: OrderPage = readPage(after);
    const { ref, mergeQueue } = page.repository;
    if (!ref) {
      throw new Error("GitHub shows no main branch.");
    }
    if (main && main.oid !== ref.target.oid) {
      throw new SnapshotChanged(
        "main moved during the read of the merge queue.",
      );
    }
    main = ref.target;
    // A fork can have no merge queue.
    if (!mergeQueue) {
      break;
    }
    const { nodes, pageInfo, totalCount } = mergeQueue.entries;
    for (const { position, pullRequest } of nodes) {
      const commit = pullRequest?.commits.nodes[0]?.commit;
      if (!pullRequest || commit?.oid !== pullRequest.headRefOid) {
        throw new SnapshotChanged(
          "GitHub does not show the commit of a queued PR.",
        );
      }
      queue.set(pullRequest.number, {
        number: pullRequest.number,
        head: commit.oid,
        position,
        migrations: migrationsOf(commit),
      });
    }
    if (!pageInfo.hasNextPage) {
      if (queue.size !== totalCount) {
        throw new SnapshotChanged("The merge queue changed during its read.");
      }
      break;
    }
    if (!pageInfo.endCursor || pageInfo.endCursor === after) {
      throw new Error("GitHub gave no next page of the merge queue.");
    }
    after = pageInfo.endCursor;
  }
  return { main: migrationsOf(main), queue: [...queue.values()] };
}

/** Reads again when the queue moves between two pages. */
export function readSnapshot(readPage: ReadPage): Snapshot {
  for (let read = 1; ; read += 1) {
    try {
      return readOnce(readPage);
    } catch (error) {
      if (!(error instanceof SnapshotChanged) || read >= READS) throw error;
    }
  }
}

export function orderProblem({
  added,
  head,
  number,
  snapshot: { main, queue },
}: {
  added: Migrations;
  head: string;
  number: number;
  snapshot: Snapshot;
}): string | undefined {
  // An entry with another commit leaves the queue, and the new one goes last.
  const own = queue.find(
    (entry) => entry.number === number && entry.head === head,
  );
  const sources = [
    { from: "main", migrations: main },
    ...queue
      .filter(
        (entry) =>
          entry.number !== number && (!own || entry.position < own.position),
      )
      .map((entry) => ({
        from: `PR #${entry.number}, which is ahead in the merge queue`,
        migrations: entry.migrations,
      })),
  ];
  const problems: string[] = [];
  let newest = { name: "", from: "" };
  for (const { from, migrations } of sources) {
    for (const name of migrations.keys()) {
      if (name > newest.name) {
        newest = { name, from };
      }
    }
  }
  for (const [name, blob] of [...added].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const holders = sources.filter(({ migrations }) => migrations.has(name));
    const other = holders.find(
      ({ migrations }) => migrations.get(name) !== blob,
    );
    const id = migrationId(name);
    const duplicate =
      id &&
      sources.find(({ migrations }) =>
        [...migrations.keys()].some(
          (file) => file !== name && migrationId(file) === id,
        ),
      );
    if (duplicate) {
      problems.push(`${name} reuses a migration ID from ${duplicate.from}.`);
    } else if (other) {
      problems.push(`${name} has different content in ${other.from}.`);
    } else if (!id && holders.length === 0 && migrationId(newest.name)) {
      problems.push(`${name} needs a migration ID after ${newest.from}.`);
    } else if (!id && holders.length === 0 && name < newest.name) {
      problems.push(`${name} sorts before ${newest.name} of ${newest.from}.`);
    }
  }
  if (problems.length === 0) {
    return undefined;
  }
  return [
    `The new migrations in ${DIRECTORY} conflict with the migration history:`,
    ...problems.map((problem) => `  ${problem}`),
    "Give each conflicting new migration a fresh name with pnpm run db:migration <name>, commit, and ship again.",
  ].join("\n");
}

export function migrationProblem({
  root,
  head,
  number,
  readPage,
}: {
  root: string;
  head: string;
  /** Read only when the branch has a new migration. */
  number: () => number;
  readPage: ReadPage;
}): string | undefined {
  const added = newMigrations(root, head);
  if (added.size === 0) {
    return undefined;
  }
  return orderProblem({
    added,
    head,
    number: number(),
    snapshot: readSnapshot(readPage),
  });
}
