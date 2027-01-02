import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, delimiter, dirname } from "node:path";
import test, { type TestContext } from "node:test";
import {
  commitAll,
  git,
  repository,
  repoRoot,
} from "./agent-review-fixtures.ts";
import { localPassBody, pullTextHash } from "./agent-review-local-pass.ts";

// Use the public queue entry for PR #672 and vary the GitHub responses.
const repo = "memexgarden/memex-v2-preview";
const maintainer = "blackforestboi";
const title =
  "Keep X attachments separate from tweet text across social providers";
const body = "## Intent\n" + title;
const workflow = readFileSync(
  join(repoRoot, ".github/workflows/ci.yml"),
  "utf8",
);
const step = workflow
  .split(/\n(?= +- name: )/)
  .find((block) => block.includes("- name: Check queued PR"));
const script = step?.split(/\n +run: \|\n/)[1];
assert.ok(script);

async function queue(context: TestContext) {
  const { directory } = await repository(context);
  writeFileSync(join(directory, "bin/package.json"), '{"type":"commonjs"}');
  const verifier = "scripts/ci/check-queue.ts";
  for (const file of [
    verifier,
    "scripts/pr-intent.ts",
    "scripts/queued-review.ts",
    ".github/workflows/auto-merge.yml",
    "package.json",
  ]) {
    cpSync(join(repoRoot, file), join(directory, file));
  }
  const base = commitAll(directory, "Install the queue verifier");
  git(directory, "update-ref", "refs/remotes/origin/main", base);
  writeFileSync(
    join(directory, verifier),
    'throw new Error("Ran the queued verifier");\n',
  );
  const head = commitAll(directory, "Replace the verifier on the PR branch");
  git(directory, "tag", "origin/main", head);
  git(directory, "checkout", "--detach", base);
  git(
    directory,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "merge",
    "--no-ff",
    "--no-edit",
    head,
  );
  assert.equal(git(directory, "rev-parse", "HEAD^2"), head);
  const temp = join(directory, "tmp");
  mkdirSync(temp);
  const signOff = {
    user: { login: maintainer },
    body: localPassBody({ head, base, text: pullTextHash({ title, body }) }),
    created_at: "2026-12-27T18:04:30Z",
    updated_at: "2026-12-27T18:04:30Z",
  };

  const answers = join(directory, "answers.json");
  return ({
    actor = "Bot",
    login = maintainer,
    signed = true,
    stale = false,
    intent = "on",
    description = body,
    entry = true,
    movedBase = false,
  } = {}) => {
    const pull = {
      number: 672,
      state: "open",
      draft: false,
      user: { login },
      title,
      body: description,
      head: { sha: head, repo: { full_name: repo } },
      base: { sha: base, ref: "main" },
    };
    writeFileSync(
      answers,
      JSON.stringify({
        "POST graphql": {
          data: {
            repository: {
              pullRequest: {
                headRefOid: stale ? base : head,
                mergeQueueEntry: entry
                  ? { enqueuer: { __typename: actor } }
                  : null,
              },
            },
          },
        },
        [`GET repos/${repo}/pulls/672`]: pull,
        [`GET repos/${repo}/issues/672/comments?per_page=100`]: signed
          ? [signOff]
          : [],
        [`GET repos/${repo}/compare/${base}...${head}?per_page=1`]: {
          merge_base_commit: { sha: movedBase ? head : base },
        },
      }),
    );
    const result = spawnSync(
      "bash",
      ["--noprofile", "--norc", "-eo", "pipefail", "-c", script!],
      {
        cwd: directory,
        encoding: "utf8",
        env: {
          PATH: [
            join(directory, "bin"),
            dirname(process.execPath),
            process.env.PATH,
          ].join(delimiter),
          FAKE_CALLS: join(directory, "calls.txt"),
          FAKE_GH_ANSWERS: answers,
          GITHUB_REPOSITORY: repo,
          GITHUB_REF_NAME:
            "gh-readonly-queue/main/pr-672-84c07387992a0a28f7e53fa35c7dfa732da80b88",
          TEMPLATE_MAINTAINERS: maintainer,
          TMPDIR: temp,
          PR_INTENT: intent,
        },
      },
    );
    if (result.status !== 0)
      throw new Error(result.stderr || String(result.error));
  };
}

test("automated queue entries keep code review across text edits and check intent separately", async (context) => {
  const check = await queue(context);
  check();
  check({ description: body + "." });
  assert.throws(() => check({ description: "" }), /Intent section/);
  for (const change of [
    { signed: false },
    { signed: false, intent: "off" },
    { movedBase: true },
  ]) {
    assert.throws(() => check(change), /matching maintainer review/);
  }
});

test("a stale queue commit or missing entry fails even on manual submissions", async (context) => {
  const check = await queue(context);
  for (const actor of ["User", "Bot"]) {
    assert.throws(() => check({ actor, stale: true }), /no longer matches/);
    assert.throws(() => check({ actor, entry: false }), /no longer matches/);
  }
});

test("manual queue entries preserve dependency and project intent exemptions", async (context) => {
  const check = await queue(context);
  const manual = { actor: "User", signed: false, description: "" };
  check({ ...manual, login: "renovate[bot]" });
  check({ ...manual, login: "dependabot[bot]" });
  check({ ...manual, intent: "OFF" });
  assert.throws(() => check(manual), /Intent section/);
});
