import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { draftSources, projectChecks } from "./ci/draft-checks.ts";
import { git, pullRequest, setup, withPull } from "./pr-ship-fixture.ts";

function workflow(name: string) {
  return readFileSync(
    new URL(`../.github/workflows/${name}.yml`, import.meta.url),
    "utf8",
  );
}

test("ordinary drafts get feedback without signing off full CI", () => {
  const draft = workflow("effect-check");
  assert.match(
    draft,
    /pull_request.draft && !contains\(github.event.pull_request.labels.\*.name, 'remote-babysit'\)/,
  );
  assert.match(
    draft,
    /check:touched-file-size[\s\S]*node scripts\/ci\/draft-checks.ts/,
  );
  assert.doesNotMatch(draft, /check:(effect|migrations|format)/);
  assert.match(draft, /labeled,\s+ready_for_review/);
  assert.match(draft, /github.event.action != 'labeled'/);
  assert.doesNotMatch(draft, /name: (Draft CI|CI passed)|cache\/save@/);
  const quick = workflow("draft-checks");
  assert.match(
    quick,
    /if: \$\{\{ github.event.action != 'labeled' && github.event.pull_request.draft && !contains\(github.event.pull_request.labels.\*.name, 'remote-babysit'\) \}\}/,
  );
  assert.match(
    quick,
    /check:effect[\s\S]*check:migrations[\s\S]*scripts\/draft-checks\.ts[\s\S]*check:format/,
  );
  // The template's runner starts these through pnpm, and Memex must have them.
  const { scripts } = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { scripts: Record<string, string> };
  for (const name of [
    "node-version:check",
    "check:script-types",
    "test:scripts:affected",
  ]) {
    assert.ok(scripts[name], name);
  }
  const full = workflow("ci");
  assert.match(full, /'remote-babysit'\) && 'Draft CI'/);
  assert.match(full, /'CI passed'/);
});

test("Memex checks compilation even when the template already lints a file", () => {
  const files = ["client/component.tsx", "scripts/sample.js", "other.ts"];
  assert.deepEqual(projectChecks(files, new Set(files.slice(0, 2))), {
    "lint:files": ["other.ts"],
    "check:react-compiler": ["client/component.tsx", "other.ts"],
  });
});

test("staging packages are built only on dispatch at the selected revision", () => {
  const staging = workflow("staging-artifacts");
  assert.equal(
    staging.split("\non:\n")[1]?.split("\n\n")[0]?.trim(),
    "workflow_dispatch:",
  );
  assert.doesNotMatch(staging, /pull_request|^ +ref:/m);
  assert.match(staging, /build-staging-artifacts\.mjs --package/);
});

test("a draft push validates only its changed sources on the merged tree", (t) => {
  const root = mkdtempSync(join(tmpdir(), "draft-checks-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: root, encoding: "utf8" },
    ).trim();
  const commit = (name: string) => {
    git("add", ".");
    git("commit", "-qm", name);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  const source = readFileSync(new URL("./ci/draft-checks.ts", import.meta.url));
  writeFileSync(join(root, "old.ts"), source);
  const base = commit("base");
  git("switch", "-qc", "draft");
  writeFileSync(join(root, "earlier.ts"), source);
  const previous = commit("first draft");
  git("mv", "old.ts", "renamed file.ts");
  writeFileSync(join(root, "notes.md"), workflow("effect-check"));
  const head = commit("revision");
  git("switch", "-q", "main");
  writeFileSync(join(root, "unrelated.ts"), source);
  const current = commit("main moved");
  git("merge", "-q", "--no-edit", "draft");
  const all = ["earlier.ts", "renamed file.ts"];
  assert.deepEqual(draftSources(root, current), all);
  assert.deepEqual(draftSources(root, current, previous, head), [
    "renamed file.ts",
  ]);
  assert.deepEqual(draftSources(root, current, current, head), all);
  assert.deepEqual(draftSources(root, current, "0".repeat(40), head), all);
  assert.deepEqual(draftSources(root, current, base, head), all);
});

for (const step of ["ship-all", "push-all"]) {
  test(`${step} runs affected checks and review in parallel, blocks publish on failure, and omits phone tests and benchmark`, (t) => {
    const x = setup(t);
    x.addDraftCI();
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
      cpSync(new URL(file, import.meta.url), join(x.root, "scripts", file));
    }
    writeFileSync(
      join(x.root, "scripts/dev/local-mobile-review.mjs"),
      `import { appendFileSync } from "node:fs";
appendFileSync(process.env.CALLS, "phone tests\\n");
`,
    );
    git(x.root, "add", ".");
    git(x.root, "commit", "-m", "Install publication scripts");
    const run = (status: number, extra: Record<string, string> = {}) =>
      spawnSync(
        process.execPath,
        ["scripts/dev/release.mjs", step, "--remote"],
        {
          cwd: x.root,
          encoding: "utf8",
          env: {
            ...process.env,
            ...withPull,
            PATH: `${join(x.root, "../bin")}${delimiter}${process.env.PATH}`,
            CALLS: join(x.root, "../calls"),
            PULLS: pullRequest(true, "old"),
            RUNS: JSON.stringify({ workflow_runs: [] }),
            REVIEW_STATUS: String(status),
            // The command merges main, and a hosted runner has no Git identity.
            GIT_AUTHOR_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
            ...extra,
          },
        },
      );
    // A merge of main changes the commit, so the checks must come after it.
    const other = join(x.root, "../other");
    git(x.root, "worktree", "add", "-q", "-b", "other", other, "origin/main");
    for (const [cwd, text] of [
      [other, "main"],
      [x.root, "branch"],
    ] as const) {
      writeFileSync(join(cwd, "conflict.txt"), text);
      git(cwd, "add", ".");
      git(cwd, "commit", "-m", `Add the file of ${text}`);
    }
    git(other, "push", "-q", "origin", "other:main");
    const conflict = run(0);
    assert.equal(conflict.status, 1, conflict.stdout + conflict.stderr);
    assert.match(conflict.stderr, /conflict\.txt/);
    assert.doesNotMatch(x.calls(), /ci:local:affected/);
    git(x.root, "checkout", "--ours", "conflict.txt");
    git(x.root, "add", ".");
    git(x.root, "commit", "-m", "Merge main");

    // Failing affected checks still let the review finish and save, and stop before pushing or starting CI.
    const failedAffected = run(0, { FAIL_RUN: "run ci:local:affected" });
    assert.equal(
      failedAffected.status,
      1,
      failedAffected.stdout + failedAffected.stderr,
    );
    assert.match(x.calls(), /^run ci:local:affected$/m);
    assert.match(x.calls(), /^run review:local$/m);
    assert.equal(x.record().checks.review?.status, "passed");
    assert.doesNotMatch(
      x.calls(),
      /phone tests|remote-babysit|ci\.yml\/runs|agent-review-local-pass|pr ready/,
    );
    assert.equal(git(x.origin, "for-each-ref", "refs/heads/feature/trial"), "");

    // Open review findings must stop before Draft CI / pushing (force a fresh review by changing PR text).
    const blocked = run(1, {
      PULLS: pullRequest(true, "old", "Updated body."),
    });
    assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
    assert.match(blocked.stderr, /open findings/);
    assert.doesNotMatch(
      x.calls(),
      /phone tests|remote-babysit|ci\.yml\/runs|agent-review-local-pass|pr ready/,
    );
    assert.equal(git(x.origin, "for-each-ref", "refs/heads/feature/trial"), "");

    const checked = run(0);
    assert.equal(checked.status, 2, checked.stdout + checked.stderr);
    const beforeLabel = x.calls().split("labels[]=remote-babysit")[0] ?? "";
    assert.match(beforeLabel, /^run ci:local:affected$/m);
    assert.match(beforeLabel, /^run review:local$/m);
    assert.match(x.calls(), /labels\[\]=remote-babysit[\s\S]*ci\.yml\/runs/);
    assert.doesNotMatch(
      x.calls(),
      /phone tests|publication-performance|agent-review-local-pass|pr ready/,
    );
  });
}

test("pr:ready draft runs affected checks before review, skips full checks, and leaves checks.check unset", (t) => {
  const x = setup(t);
  for (const file of [
    "memex-merge-queue.ts",
    "migration-order.ts",
    "../server/scripts/database/migration-plan.mjs",
    "queued-review.ts",
    "agent-review-shared.ts",
    "agent-review-constants.ts",
    "dev/release.mjs",
    "dev/release-timing.mjs",
  ]) {
    cpSync(new URL(file, import.meta.url), join(x.root, "scripts", file));
  }
  git(x.root, "add", ".");
  git(x.root, "commit", "-m", "Install release script");
  const runDraft = (extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, ["scripts/dev/release.mjs", "draft"], {
      cwd: x.root,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(x.root, "../bin")}${delimiter}${process.env.PATH}`,
        CALLS: join(x.root, "../calls"),
        ...extra,
      },
    });

  const failedAffected = runDraft({ FAIL_RUN: "run ci:local:affected" });
  assert.equal(
    failedAffected.status,
    1,
    failedAffected.stdout + failedAffected.stderr,
  );
  assert.doesNotMatch(x.calls(), /run review:local|ci:checks/);

  const passed = runDraft();
  assert.equal(passed.status, 0, passed.stdout + passed.stderr);
  assert.match(x.calls(), /run ci:local:affected[\s\S]*run review:local/);
  assert.doesNotMatch(x.calls(), /ci:checks|local-mobile-review/);
  assert.match(passed.stdout, /Checks at [0-9a-f]{12}, on base /);
  assert.match(passed.stdout, /`pnpm run ci:local:affected`: passed/);
  assert.match(passed.stdout, /`pnpm run review:local`: passed/);
  assert.match(passed.stdout, /GitHub runs the rest/);
  const record = x.record();
  assert.equal(record.checks.review?.status, "passed");
  assert.equal(record.checks.check, undefined);
});
