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
import { draftSources } from "./ci/draft-checks.ts";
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
    /check:effect[\s\S]*check:migrations[\s\S]*check:format[\s\S]*node scripts\/ci\/draft-checks.ts/,
  );
  assert.doesNotMatch(draft, /name: (Draft CI|CI passed)|cache\/save@/);
  const full = workflow("ci");
  assert.match(full, /'remote-babysit'\) && 'Draft CI'/);
  assert.match(full, /'CI passed'/);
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
  test(`${step} stops on findings before the phone tests and full remote CI`, (t) => {
    const x = setup(t);
    x.addDraftCI();
    for (const file of [
      "merge-queue.ts",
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
    const run = (status: number) =>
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
          },
        },
      );
    const blocked = run(1);
    assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
    assert.match(blocked.stderr, /open findings/);
    assert.doesNotMatch(
      x.calls(),
      /phone tests|remote-babysit|ci.yml\/runs|agent-review-local-pass|pr ready/,
    );
    assert.equal(git(x.origin, "for-each-ref", "refs/heads/feature/trial"), "");
    const checked = run(0);
    assert.equal(checked.status, 2, checked.stdout + checked.stderr);
    assert.match(
      x.calls(),
      /run review:local[\s\S]*phone tests[\s\S]*labels\[\]=remote-babysit[\s\S]*ci.yml\/runs/,
    );
    assert.equal(x.calls().match(/^run review:local$/gm)?.length, 2);
    assert.doesNotMatch(x.calls(), /agent-review-local-pass|pr ready/);
  });
}
