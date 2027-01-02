import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  commitAll,
  git,
  repository,
  repoRoot,
} from "./agent-review-fixtures.ts";
import { localPassBody, pullTextHash } from "./agent-review-local-pass.ts";

const repo = "memexgarden/memex-v2-preview";
const maintainer = "blackforestboi";
const text = { title: "Import Memex v1", body: "## Intent" };

async function command(context: TestContext, migration?: string) {
  const fixture = await repository(context);
  const { directory, base } = fixture;
  let { head } = fixture;
  if (migration) {
    mkdirSync(join(directory, dirname(migration)), { recursive: true });
    cpSync(join(repoRoot, migration), join(directory, migration));
    head = commitAll(directory, "Add a migration");
  }
  for (const file of [
    "memex-merge-queue.ts",
    "migration-order.ts",
    "../server/scripts/database/migration-plan.mjs",
    "queued-review.ts",
    "pr-remote.ts",
    "pr-intent.ts",
    "regression-test.ts",
    "pr-ready-checks.ts",
    "incremental-tests.ts",
    "incremental-test-store.ts",
    "check-app-test-inputs.ts",
    "pr-ready-state.ts",
    "ci-inputs.ts",
    "check-black-box-coverage.ts",
  ]) {
    cpSync(join(repoRoot, "scripts", file), join(directory, "scripts", file));
  }
  writeFileSync(join(directory, "bin/package.json"), '{"type":"commonjs"}');
  const url = `https://github.com/${repo}.git`;
  git(directory, "remote", "add", "origin", url);
  git(directory, "config", `url.${directory}/.git.insteadOf`, url);
  const branch = git(directory, "branch", "--show-current");

  const pull = {
    ...text,
    number: 705,
    draft: false,
    labels: [],
    html_url: `https://github.com/${repo}/pull/705`,
    user: { login: maintainer },
    head: { sha: head, repo: { full_name: repo } },
    base: { sha: base, ref: "main" },
  };
  const signOff = {
    user: { login: maintainer },
    body: localPassBody({ head, base, text: pullTextHash(text) }),
    created_at: "2026-12-28T14:23:38Z",
    updated_at: "2026-12-28T14:23:38Z",
  };
  const state = (isInMergeQueue: boolean) => ({
    data: {
      repository: {
        viewerPermission: "WRITE",
        pullRequest: {
          id: "PR_705",
          state: "OPEN",
          isDraft: false,
          headRefOid: head,
          mergeStateStatus: "CLEAN",
          isMergeQueueEnabled: true,
          isInMergeQueue,
          autoMergeRequest: null,
        },
      },
    },
  });
  const calls = join(directory, "calls.txt");
  const answers = join(directory, "answers.json");
  const queue = (
    comment: object,
    shown = pull,
    sequence: object[] = shown === pull
      ? [state(false), { data: {} }, state(true)]
      : [state(false), state(true)],
  ) => {
    writeFileSync(calls, "");
    writeFileSync(
      answers,
      JSON.stringify({
        [`GET repos/${repo}/pulls?head=memexgarden:${branch}&state=open`]: [
          pull,
        ],
        [`GET repos/${repo}/pulls/705`]: shown,
        [`GET repos/${repo}/actions/variables/TEMPLATE_MAINTAINERS`]: {
          value: `${maintainer},poltak`,
        },
        [`GET repos/${repo}/issues/705/comments?per_page=100`]: [comment],
        [`GET repos/${repo}/compare/${base}...${head}?per_page=1`]: {
          merge_base_commit: { sha: base },
        },
        [`GET repos/${repo}/compare/${base}...${base}?per_page=1`]: {
          merge_base_commit: { sha: base },
        },
        "POST graphql": { sequence },
      }),
    );
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["scripts/memex-merge-queue.ts"],
      {
        cwd: directory,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: [join(directory, "bin"), process.env.PATH].join(delimiter),
          FAKE_CALLS: calls,
          FAKE_GH_ANSWERS: answers,
        },
      },
    );
    const mutations = readFileSync(calls, "utf8")
      .split("\n")
      .filter((line) => line.includes("mutation("));
    return { status, mutations, output: stdout + stderr };
  };
  return { base, head, pull, signOff, state, queue };
}

test("pr:queue sends no request without a sign-off that counts, and queues with one", async (context) => {
  const { base, head, pull, signOff, queue } = await command(context);
  for (const comment of [
    { ...signOff, updated_at: "2026-12-28T14:30:00Z" },
    { ...signOff, user: { login: "contributor" } },
    { ...signOff, body: signOff.body.replaceAll(head, base) },
  ]) {
    const refused = queue(comment);
    assert.equal(refused.status, 1, refused.output);
    assert.match(refused.output, /No maintainer sign-off counts/);
    assert.deepEqual(refused.mutations, []);
  }
  // REST still shows the previous commit, which has a sign-off that counts.
  const behind = queue(
    {
      ...signOff,
      body: localPassBody({ head: base, base, text: pullTextHash(text) }),
    },
    { ...pull, head: { ...pull.head, sha: base } },
  );
  assert.equal(behind.status, 0, behind.output);
  assert.deepEqual(behind.mutations, []);

  const queued = queue(signOff);
  assert.equal(queued.status, 0, queued.output);
  assert.equal(queued.mutations.length, 1);
  assert.match(queued.mutations[0]!, /enqueuePullRequest/);
  assert.ok(queued.mutations[0]!.includes(head));
});

// PR #704 and the pull requests of its queue on 28 December 2026.
const DIRECTORY = "server/database/migrations";
const added = "20261228153500_grant_direct_pg_search_backlinks_and_chunks.sql";
const files = (oid: string, ...names: string[]) => ({
  oid,
  file: {
    object: {
      entries: names.map((name) => ({
        name,
        oid: git(repoRoot, "hash-object", `${DIRECTORY}/${name}`),
        type: "blob",
      })),
    },
  },
});
const order = (...ahead: string[]) => ({
  data: {
    repository: {
      ref: {
        target: files(
          "8c80db3bddff77efa57933a23b6ec0ff5e155386",
          "20261228151000_keep_v1_links_on_the_import.sql",
        ),
      },
      mergeQueue: {
        entries: {
          totalCount: ahead.length,
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: ahead.map((name, index) => ({
            position: index + 1,
            pullRequest: {
              number: 716,
              headRefOid: "06645f1e99",
              commits: { nodes: [{ commit: files("06645f1e99", name) }] },
            },
          })),
        },
      },
    },
  },
});

test("pr:queue reports a PR with a later migration that entered first, and keeps the entry", async (context) => {
  const { pull, signOff, state, queue } = await command(
    context,
    `${DIRECTORY}/${added}`,
  );
  const later = "20261228170000_reserve_transcription_credits.sql";
  const accepted = queue(signOff, pull, [
    state(false),
    order(),
    { data: {} },
    state(true),
    order(),
  ]);
  assert.equal(accepted.status, 0, accepted.output);
  assert.equal(accepted.mutations.length, 1);

  const refused = queue(signOff, pull, [state(false), order(later)]);
  assert.equal(refused.status, 1, refused.output);
  assert.match(refused.output, /NOT IN THE MERGE QUEUE/);
  assert.match(
    refused.output,
    new RegExp(`${added} sorts before ${later} of PR #716`),
  );
  assert.deepEqual(refused.mutations, []);

  const raced = queue(signOff, pull, [
    state(false),
    order(),
    { data: {} },
    state(true),
    order(later),
  ]);
  assert.equal(raced.status, 1, raced.output);
  assert.match(raced.output, /MIGRATION ORDER WRONG OR NOT CHECKED/);
  assert.match(raced.output, /sorts before/);
  assert.equal(raced.mutations.length, 1);
  assert.match(raced.mutations[0]!, /enqueuePullRequest/);
});
