import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const folder = "server/database/migrations";
const manifest = "migration-order.json";

/** Holds the whole schema of the migrations that came before it. */
export const BASELINE = "20261217120000_baseline.sql";

/** Whether a ledger has exactly the migrations that the baseline replaced. */
export function completesBaselineHistory(applied) {
  const history = [...applied.keys()]
    .sort()
    .map((name) => `${name}:${applied.get(name)}\n`)
    .join("");
  return (
    createHash("sha256").update(history).digest("hex") ===
    "5b6252d1fddeb3e3d5af4eefe0e70ec3ddef0dd82f40f15353670713e991470a"
  );
}

const ordered = /^m\d{17}_([0-9a-f]{32})_[a-z][a-z0-9_]*\.sql$/;

// PostgreSQL gives multiple statements in one query an implicit transaction.
// Only split at explicit boundaries, since function bodies also contain semicolons.
export function migrationQueries(sql) {
  return sql.split(/^-- memex:separate-query\r?$/m);
}

export function migrationId(name) {
  return ordered.exec(name)?.[1];
}

function git(root, ...args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  }).trimEnd();
}

function checkNames(files) {
  const ids = new Set();
  for (const name of files) {
    const id = migrationId(name);
    if (!id && name.startsWith("m"))
      throw new Error(`Invalid migration name: ${name}`);
    if (id && ids.has(id)) throw new Error(`Duplicate migration ID: ${name}`);
    if (id) ids.add(id);
  }
}

// On a topic branch, an update from main can be the second parent. Its
// migrations have already shipped and must precede all work of the branch.
function integratedBase(root) {
  const branch = git(root, "branch", "--show-current");
  if (branch === "main") return "HEAD";
  // A fork can have an old origin/main even after updating from upstream.
  const remotes = git(root, "remote").split("\n");
  const remote = ["upstream", "origin"].find((name) => remotes.includes(name));
  const main = remote ? `refs/remotes/${remote}/main` : "refs/heads/main";
  if (
    !git(root, "for-each-ref", "--format=%(refname)", main)
      .split("\n")
      .includes(main)
  ) {
    throw new Error(
      `Missing ${main}. Fetch main before building the migration order.`,
    );
  }
  const base = git(root, "merge-base", "HEAD", main);
  if (branch) return base;
  // The main queue creates merge commits. A detached release can contain
  // more of those merges than the local main ref. Stop at the first topic
  // commit so all its pending files stay in one batch. If main came in as
  // a second parent, the first commit here does not extend the known base.
  const history = git(
    root,
    "rev-list",
    "--first-parent",
    "--reverse",
    "--parents",
    `${base}..HEAD`,
  );
  let integrated = base;
  for (const line of history.split("\n")) {
    const [commit, parent, merged] = line.split(" ");
    if (parent !== integrated || !merged) break;
    integrated = commit;
  }
  return integrated;
}

// Each integration adds one batch. Within a batch the generator's timestamp
// preserves the author's order, even when a pull request contains many commits.
export function sourceOrder(root, files, ref) {
  checkNames(files);
  const legacy = files.filter((name) => !migrationId(name)).sort();
  const pending = new Set(files.filter(migrationId));
  if (!pending.size) return legacy;
  if (!existsSync(path.join(root, ".git"))) {
    throw new Error(
      "Missing migration-order.json. Build the migration package from a Git checkout.",
    );
  }
  const base = ref ?? integratedBase(root);
  const shallow = git(
    root,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "shallow",
  );
  const boundaries = new Set(
    existsSync(shallow) ? readFileSync(shallow, "utf8").split("\n") : [],
  );
  const history = git(
    root,
    "log",
    "--first-parent",
    "--diff-merges=first-parent",
    "--diff-filter=A",
    "--no-renames",
    "--no-color",
    "--reverse",
    "--format=%H",
    "--name-only",
    base,
    "--",
    `:(glob)${folder}/m*.sql`,
  );
  const result = [...legacy];
  let batch = [];
  let boundary = false;
  for (const line of history.split("\n")) {
    if (!line) continue;
    if (!line.startsWith(folder + "/")) {
      result.push(...batch.sort());
      batch = [];
      boundary = boundaries.has(line);
      continue;
    }
    const name = line.slice(folder.length + 1);
    if (!pending.delete(name)) continue;
    if (boundary)
      throw new Error(
        "Incomplete migration history. Run git fetch --unshallow before building the migration order.",
      );
    batch.push(name);
  }
  // An explicit revision has no uncommitted migrations.
  if (ref && pending.size)
    throw new Error(`Missing migration history for ${[...pending].join(", ")}`);
  return [...result, ...batch.sort(), ...[...pending].sort()];
}

const sqlFiles = (dir) =>
  readdirSync(dir).filter((file) => file.endsWith(".sql"));

/** Release hashes, including builds of a previous commit, use the same order. */
export function revisionOrder(root, ref) {
  if (!ref) return migrationNames(path.join(root, folder));
  const files = git(root, "ls-tree", "--name-only", "-r", ref, "--", folder)
    .split("\n")
    .filter(
      (file) => file.endsWith(".sql") && path.posix.dirname(file) === folder,
    )
    .map((file) => path.posix.basename(file));
  return sourceOrder(root, files, ref);
}

function entries(dir, names) {
  return names.map((name) => ({
    name,
    sha256: createHash("sha256")
      .update(readFileSync(path.join(dir, name)))
      .digest("hex"),
  }));
}

function checkedOrder(files, names) {
  if (
    !Array.isArray(names) ||
    names.length !== files.length ||
    new Set(names).size !== files.length ||
    !files.every((file) => names.includes(file))
  ) {
    throw new Error("Migration order must list every SQL file exactly once.");
  }
  checkNames(names);
  const legacy = files.filter((name) => !migrationId(name)).sort();
  if (legacy.some((name, i) => name !== names[i]))
    throw new Error("Legacy migration order changed.");
  return names;
}

/** Packaged installations have no Git history. Check all files before any SQL runs. */
export function migrationNames(dir) {
  const files = sqlFiles(dir);
  const file = path.join(dir, manifest);
  if (existsSync(file)) {
    const records = JSON.parse(readFileSync(file, "utf8"));
    const names = checkedOrder(
      files,
      records.map((record) => record.name),
    );
    for (const [i, entry] of entries(dir, names).entries()) {
      if (entry.sha256 !== records[i].sha256)
        throw new Error(`Migration package changed: ${entry.name}`);
    }
    return names;
  }
  const root = path.resolve(dir, "../../..");
  if (
    process.env.GITHUB_ACTIONS === "true" &&
    process.env.MEMEX_CI_MIGRATION_ORDER &&
    process.env.GITHUB_WORKSPACE &&
    realpathSync(root) === realpathSync(process.env.GITHUB_WORKSPACE)
  ) {
    return checkedOrder(
      files,
      JSON.parse(process.env.MEMEX_CI_MIGRATION_ORDER),
    );
  }
  return sourceOrder(root, files);
}

/** A database copy may deliberately ship only a prefix of the migrations. */
export function writeMigrationOrder(root, dir, partial = false) {
  const files = sqlFiles(dir);
  const order = revisionOrder(root);
  const names = checkedOrder(
    files,
    partial ? order.slice(0, files.length) : order,
  );
  const records = entries(path.join(root, folder), names);
  if (JSON.stringify(records) !== JSON.stringify(entries(dir, names))) {
    throw new Error("Migration files changed while packaging.");
  }
  writeFileSync(
    path.join(dir, manifest),
    JSON.stringify(records, null, 2) + "\n",
  );
}
