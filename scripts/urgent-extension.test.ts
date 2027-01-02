import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { parseCliArgs } from "./deploy/release/chrome-web-store-args.mjs";
import { selectUnshipped } from "./deploy/release/urgent-extension.mjs";
import { parseCliArgs as parseOlderCliArgs } from "./test-fixtures/chrome-web-store-args-before-replace.mjs";

function createRepository(t: TestContext) {
  const directory = realpathSync(
    mkdtempSync(path.join(tmpdir(), "urgent-extension-")),
  );
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cwd = path.join(directory, "repository");
  mkdirSync(cwd);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd, encoding: "utf8" },
    ).trim();
  git("init", "--quiet");
  const commit = (message: string) => {
    git("add", "--all");
    git("commit", "--quiet", "--allow-empty", "--no-verify", "-m", message);
    return git("rev-parse", "HEAD");
  };
  return { directory, cwd, git, commit };
}

test("an urgent pull request counts until a release ships it", (t) => {
  const { cwd, commit } = createRepository(t);
  const [before, fix, after, later] = ["before", "fix", "after", "later"].map(
    commit,
  );
  const select = (
    shippedSha: string | undefined,
    releaseSha: string,
    oid = fix,
  ) =>
    selectUnshipped({
      pullRequests: [{ number: 7, mergeCommit: { oid } }],
      shippedSha,
      releaseSha,
      cwd,
    });

  assert.deepEqual(select(before, fix), [7]);
  assert.deepEqual(select(before, later), [7]);
  assert.deepEqual(select(undefined, later), [7]);
  assert.deepEqual(select(fix, after), []);
  assert.deepEqual(select(after, later), []);
  assert.deepEqual(select(undefined, before), []);
  // Merged after the checkout, so this clone does not have the commit.
  assert.deepEqual(select(before, later, "1".repeat(40)), []);
  assert.throws(() => select("1".repeat(40), later), /bad object|bad revision/);
});

const workflow = readFileSync(
  path.join(import.meta.dirname, "../.github/workflows/release-extension.yml"),
  "utf8",
);

function readStep(name: string, outputs: Record<string, string> = {}) {
  const step = workflow
    .split("      - name: ")
    .find((text) => text.startsWith(`${name}\n`));
  const [settings, rest] = step?.split("        run: |\n") ?? [];
  const command = rest?.split("\n\n")[0];
  assert.ok(settings && command, `The workflow has no step "${name}"`);
  const env = Object.fromEntries(
    [...settings.matchAll(/^ {10}(\w+): \$\{\{ (.+) \}\}$/gm)].map(
      ([, key, expression]) => [key, outputs[expression] ?? ""],
    ),
  );
  const id = /^ {8}id: (\S+)$/m.exec(settings)?.[1];
  return { command, env, id };
}

function writeCommand(directory: string, name: string, script: string) {
  const bin = path.join(directory, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, {
    mode: 0o755,
  });
  return `${bin}:${process.env.PATH}`;
}

test("the urgent choice reaches the publish step, which an older commit can run", (t) => {
  const { directory, cwd, git, commit } = createRepository(t);
  const scripts = path.join(cwd, "scripts/deploy/release");
  const copyScript = (name: string) =>
    copyFileSync(
      path.join(import.meta.dirname, "deploy/release", name),
      path.join(scripts, name),
    );
  mkdirSync(scripts, { recursive: true });
  copyScript("ledger.mjs");
  copyScript("targets.mjs");
  const shipped = commit("shipped");
  const fix = commit("fix");
  copyScript("urgent-extension.mjs");
  const workflowSha = commit("add the urgent check");
  git("checkout", "--quiet", fix);
  assert.equal(existsSync(path.join(scripts, "urgent-extension.mjs")), false);

  const github = path.join(directory, "github.mjs");
  writeFileSync(
    github,
    `const deployments = [
      { id: 1, sha: ${JSON.stringify(shipped)}, payload: { hash: "hash", sha: ${JSON.stringify(shipped)} } },
    ];
    globalThis.fetch = async (url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === "/repos/owner/repo/deployments/1/statuses") {
        return Response.json([{ state: "success" }]);
      }
      if (
        pathname === "/repos/owner/repo/deployments" &&
        searchParams.get("environment") === "release/extension"
      ) {
        return Response.json(deployments);
      }
      return new Response("unexpected request", { status: 404 });
    };`,
  );

  const urgencyStep = readStep("Check for an urgent fix");
  const checkUrgency = (labelled: string) => {
    const nodes = [{ number: 7, mergeCommit: { oid: labelled } }];
    const label = { pullRequests: { nodes } };
    const response = JSON.stringify({ data: { repository: { label } } });
    const output = path.join(directory, "output");
    writeFileSync(output, "");
    execFileSync("bash", ["-e", "-c", urgencyStep.command], {
      cwd,
      env: {
        ...process.env,
        PATH: writeCommand(directory, "gh", `echo '${response}'`),
        NODE_OPTIONS: `--import=${pathToFileURL(github).href}`,
        GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_SHA: workflowSha,
        GITHUB_TOKEN: "token",
        RELEASE_SHA: fix,
        RUNNER_TEMP: directory,
      },
    });
    const urgent = /^urgent=(.*)$/m.exec(readFileSync(output, "utf8"))?.[1];
    assert.ok(urgent);
    return urgent;
  };

  const received = path.join(directory, "received");
  const PATH = writeCommand(
    directory,
    "pnpm",
    `[ "$1 $2" = "run deploy:ext:chrome" ] || exit 1
shift 2
printf '%s\\n' "$@" > '${received}'`,
  );
  const publish = (urgent: string) => {
    const { command, env } = readStep(
      "Upload and publish to Chrome Web Store",
      { [`steps.${urgencyStep.id}.outputs.urgent`]: urgent },
    );
    execFileSync("bash", ["-e", "-c", command], {
      cwd,
      env: { ...process.env, ...env, PATH },
    });
    const args = readFileSync(received, "utf8").trim().split("\n");
    // The older script gets the same arguments and stops at an unknown one.
    assert.equal(parseOlderCliArgs(args, env).publish, true);
    return parseCliArgs(args, env);
  };

  const release = (labelled: string) => {
    const options = publish(checkUrgency(labelled));
    assert.equal(options.publish, true);
    return options.replaceReview;
  };
  assert.equal(release(fix), true);
  assert.equal(release(shipped), false);
  assert.equal(release(workflowSha), false);
});
