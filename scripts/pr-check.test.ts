import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  GITLEAKS_SHA256,
  GITLEAKS_VERSION,
  gitleaksAsset,
} from "./pr-check.ts";
import {
  check,
  commit,
  executable,
  fixture,
  type Fixture,
  git,
  read,
  RECEPTOR_CHECK,
  SCENARIO,
  SCRIPT,
} from "./pr-check-fixture.ts";
import { localCiCommands } from "./pr-ready-checks.ts";

test("a fork compares with the newer main of upstream, not its own main", (context) => {
  const setup = fixture(context);
  const head = commit(setup.work, { [SCENARIO]: "export {};\n" }, "change");
  const result = check(setup);
  assert.equal(result.status, 0, result.output);
  assert.notEqual(setup.upstreamMain, setup.forkMain);
  assert.deepEqual(result.log, [
    `pnpm run ci:checks:fast base=${setup.upstreamMain}`,
    `gitleaks git --redact --verbose --no-banner --log-opts=${setup.upstreamMain}..HEAD .`,
    `${RECEPTOR_CHECK} base=${setup.upstreamMain}`,
  ]);
  assert.match(result.output, /against upstream\/main \(merge base /);
  assert.match(result.output, /All applicable checks passed at /);
  assert.equal(git(setup.work, "rev-parse", "HEAD"), head);
});

// `ci:checks` selects affected script tests, by default against `origin/main`,
// which is the fork here.
test("a script change that the fork's main already has still selects its test", (context) => {
  const setup = fixture(context);
  const selector = new URL("./run-script-tests.ts", import.meta.url).href;
  const selected = path.join(setup.dir, "selected");
  const program = path.join(setup.dir, "select.mjs");
  writeFileSync(
    program,
    `import { writeFileSync } from "node:fs";
import { selectScriptTests } from ${JSON.stringify(selector)};
const files = selectScriptTests({ root: process.cwd(), affected: true });
writeFileSync(${JSON.stringify(selected)}, files.join(","));
`,
  );
  executable(
    path.join(setup.dir, "bin/pnpm"),
    `[ "$*" = "run ci:checks" ] || exit 0\nexec "${process.execPath}" "${program}"`,
  );
  commit(
    setup.work,
    { "scripts/tool.ts": "export {};\n", "scripts/tool.test.ts": "\n" },
    "change",
  );
  git(setup.work, "push", "--quiet", "origin", "HEAD:main");
  assert.equal(
    git(setup.work, "rev-parse", "origin/main"),
    git(setup.work, "rev-parse", "HEAD"),
  );
  const result = check(setup);
  assert.equal(result.status, 0, result.output);
  assert.equal(readFileSync(selected, "utf8"), "scripts/tool.test.ts");
});

test("each job that does not run says why", (context) => {
  const setup = fixture(context);
  commit(setup.work, { [SCENARIO]: "export {};\n" }, "change");
  const { output } = check(setup);
  for (const line of [
    "- Script tests: not needed, no script test input changed",
    "- App tests: not needed, no app test input changed",
    "- Browser tests: not needed, no browser test input changed",
    "- Live start: not needed, no live start input changed",
    "- Distribution builds: not needed, no distribution input changed",
    "- Native mobile review: not needed, no mobile app input changed",
  ]) {
    assert.ok(output.includes(line), `${line}\n${output}`);
  }
});

test("without upstream, the base is the default branch of origin", (context) => {
  const setup = fixture(context);
  git(setup.work, "remote", "remove", "upstream");
  commit(setup.work, { "docs/change.md": "Change\n" }, "change");
  const result = check(setup);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /against origin\/main \(merge base /);
  assert.ok(result.log[0]!.endsWith(`base=${setup.forkMain}`));
});

test("the default branch of upstream can be master", (context) => {
  const setup = fixture(context, { branch: "master" });
  commit(setup.work, { "docs/change.md": "Change\n" }, "change");
  const result = check(setup);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /against upstream\/master /);
  assert.ok(result.log[0]!.endsWith(`base=${setup.upstreamMain}`));
});

// The contributor runs the hosted-only jobs of `pr:ship` too.
function toolchainChange(context: TestContext) {
  const setup = fixture(context, {
    files: { "client/src/app.ts": "export {};\n" },
  });
  commit(
    setup.work,
    {
      "package.json": JSON.stringify({
        scripts: { "ci:local:project": "true", other: "true" },
      }),
      "scripts/ci-inputs.project.json": JSON.stringify({
        hostedOnly: ["appTests", "browser", "liveStart"],
      }),
      "client/src/app.ts": "export const changed = true;\n",
    },
    "change",
  );
  const result = check(setup);
  assert.equal(result.status, 0, result.output);
  return { setup, result };
}

test("a change of the toolchain runs each job, also the hosted-only ones", (context) => {
  const { setup, result } = toolchainChange(context);
  const base = `base=${setup.upstreamMain}`;
  assert.deepEqual(result.log, [
    `pnpm run ci:checks ${base}`,
    `gitleaks git --redact --verbose --no-banner --log-opts=${setup.upstreamMain}..HEAD .`,
    `pnpm exec playwright install --only-shell chromium ${base}`,
    `pnpm run test:app ${base}`,
    `pnpm run test:browser:install ${base}`,
    `pnpm run test:browser --forbid-only ${base}`,
    `pnpm run test:live-start ${base}`,
    `${RECEPTOR_CHECK} ${base}`,
    `pnpm exec node scripts/ci/build-distributions.mjs --targets extension,mobile,obsidian,provider-runtime,sdk,agent-plugins ${base}`,
  ]);
  assert.ok(
    result.output.includes(
      "- Chromium of the app tests: pnpm exec playwright install --only-shell chromium",
    ),
    result.output,
  );
  assert.doesNotMatch(
    result.output,
    /Rendering benchmark|publication-performance/,
  );
});

test("the selection is the one of local shipping, without the maintainer's project checks", (context) => {
  const changes: Record<string, string>[] = [
    { "docs/change.md": "Change\n" },
    { "scripts/tool.ts": "export {};\n" },
    { "client/src/app.ts": "export {};\n" },
    { "testing/e2e/scenarios/a.e2e.ts": "export {};\n" },
    { "package.json": '{"scripts":{"ci:local:project":"echo"}}\n' },
  ];
  for (const files of changes) {
    const setup = fixture(context);
    commit(setup.work, files, "change");
    const result = check(setup);
    assert.equal(result.status, 0, result.output);
    const shipping = localCiCommands({
      root: setup.work,
      changedFiles: Object.keys(files),
    }).map((args) => `pnpm ${args.join(" ")}`);
    // It ends in the customization checks, which run only in an instance.
    assert.equal(shipping.pop(), "pnpm run ci:local:project");
    // `pr:ship` leaves the distribution builds to hosted CI.
    const ran = result.log
      .filter(
        (line) =>
          line.startsWith("pnpm ") &&
          !line.includes("install") &&
          !line.includes("build-distributions"),
      )
      .map((line) => line.replace(/ base=\w+$/, ""));
    assert.deepEqual(ran, [...shipping, RECEPTOR_CHECK], Object.keys(files)[0]);
  }
});

test("an instance also runs its customization checks", (context) => {
  const setup = fixture(context, { files: { "memex-version.json": "{}\n" } });
  commit(setup.work, { "docs/change.md": "Change\n" }, "change");
  const result = check(setup);
  assert.equal(result.status, 0, result.output);
  assert.ok(
    result.log.includes(
      `pnpm run memex:sync check-publish base=${setup.upstreamMain}`,
    ),
  );
});

test("a failed check fails the command and stops the later checks", (context) => {
  const setup = fixture(context);
  commit(
    setup.work,
    {
      "package.json": JSON.stringify({
        scripts: { "ci:local:project": "true", other: "true" },
      }),
    },
    "change",
  );
  const result = check(setup, { PNPM_FAIL: "run test:app" });
  assert.equal(result.status, 1, result.output);
  assert.match(
    result.output,
    /App tests failed: pnpm run test:app ended with exit code 3\. The checks after it did not run\./,
  );
  assert.equal(
    result.log.at(-1),
    `pnpm run test:app base=${setup.upstreamMain}`,
  );
  assert.doesNotMatch(result.output, /All applicable checks passed/);
});

test("missing prerequisites stop the command before any check", async (context) => {
  const cases: [string, (setup: Fixture) => void, RegExp][] = [
    [
      "uncommitted changes",
      (setup) => writeFileSync(path.join(setup.work, "new.md"), "New\n"),
      /Commit your changes first/,
    ],
    [
      "no install",
      (setup) =>
        rmSync(path.join(setup.work, "node_modules"), { recursive: true }),
      /Run pnpm install --frozen-lockfile first/,
    ],
    [
      "no remote",
      (setup) => {
        git(setup.work, "remote", "remove", "upstream");
        git(setup.work, "remote", "remove", "origin");
      },
      /no `upstream` or `origin` remote/,
    ],
    [
      "an unreachable upstream",
      (setup) =>
        git(
          setup.work,
          "remote",
          "set-url",
          "upstream",
          path.join(setup.dir, "gone.git"),
        ),
      /Git could not read the default branch of upstream/,
    ],
    [
      "no change",
      (setup) => git(setup.work, "reset", "--quiet", "--hard", "upstream/main"),
      /The branch changes no file/,
    ],
    [
      "a download with another checksum",
      (setup) =>
        rmSync(path.join(setup.work, ".cache/tools"), { recursive: true }),
      /has the checksum [0-9a-f]{64}, not /,
    ],
    [
      "a shallow clone",
      (setup) => {
        git(setup.work, "push", "--quiet", "origin", "HEAD:refs/heads/feature");
        rmSync(setup.work, { recursive: true });
        const fork = `file://${path.join(setup.dir, "fork.git")}`;
        const options = "--quiet --depth=1 --branch=feature --no-single-branch";
        git(setup.dir, "clone", ...options.split(" "), fork, "work");
        const upstream = path.join(setup.dir, "upstream.git");
        git(setup.work, "remote", "add", "upstream", upstream);
        mkdirSync(path.join(setup.work, "node_modules"));
      },
      /shallow clone\. Get the full history: git fetch --unshallow/,
    ],
    [
      "another Gitleaks version",
      (setup) =>
        executable(
          path.join(
            setup.work,
            `.cache/tools/gitleaks-${GITLEAKS_VERSION}/gitleaks`,
          ),
          "echo 8.0.0",
        ),
      /is not Gitleaks 8\.30\.1/,
    ],
  ];
  for (const [name, change, message] of cases) {
    const setup = fixture(context);
    commit(setup.work, { "docs/change.md": "Change\n" }, "change");
    change(setup);
    const result = check(setup);
    assert.equal(result.status, 1, `${name}: ${result.output}`);
    assert.match(result.output, message, name);
    assert.ok(
      result.log.every((line) => line.startsWith("curl ")),
      `${name}: ${result.log.join("\n")}`,
    );
  }
});

test("Gitleaks has the release and options of the hosted job", () => {
  const workflow = read("../.github/workflows/secret-scan.yml");
  assert.match(
    workflow,
    new RegExp(`GITLEAKS_VERSION: ${GITLEAKS_VERSION}\\n`),
  );
  assert.match(
    workflow,
    new RegExp(
      `GITLEAKS_SHA256: ${GITLEAKS_SHA256[gitleaksAsset("linux", "x64")]}\\n`,
    ),
  );
  assert.match(
    workflow,
    /gitleaks" git --redact --verbose --no-banner \\\n\s+--log-opts="\$range" \./,
  );
  assert.throws(
    () => gitleaksAsset("win32", "x64"),
    /no release for win32 x64/,
  );
  assert.equal(existsSync(SCRIPT), true);
});

// When all inputs changed, each command of the hosted jobs runs locally, but
// with only the affected script tests. The package scripts expand to them.
test("the contributor check runs each hosted CI command or its affected form", (context) => {
  const { result } = toolchainChange(context);
  const scripts = (
    JSON.parse(read("../package.json")) as { scripts: Record<string, string> }
  ).scripts;
  const ran = result.log
    .filter((line) => line.startsWith("pnpm "))
    .map((line) => line.replace(/ base=\w+$/, ""))
    .flatMap((line) => {
      const name = /^pnpm run ([^ ]+)$/.exec(line)?.[1];
      return name && scripts[name]?.includes(" && ")
        ? scripts[name].split(" && ")
        : [line];
    });
  const workflow = read("../.github/workflows/ci.yml");
  const browser = read("../.github/actions/playwright-cache/action.yml");
  const hosted = [
    ...`${workflow}\n${browser}`.matchAll(
      /^\s+run: (pnpm (?:run|exec) [^\n]+)$/gm,
    ),
  ].map((match) => match[1]!.replace(/ --shard=.*$/, ""));
  assert.equal(hosted.length, 9);
  assert.equal(hosted.filter((line) => line === "pnpm run test:app").length, 4);
  for (const command of hosted) {
    const local = command.replace(/:scripts$/, ":scripts:affected");
    assert.ok(ran.includes(local), `${local}\n${ran.join("\n")}`);
  }
  // When `checks` skips lint via MEMEX_SKIP_LINT_IN_FAST_CHECKS, `lint` runs
  // both disjoint halves in parallel.
  if (workflow.includes("MEMEX_SKIP_LINT_IN_FAST_CHECKS")) {
    assert.match(workflow, /shard:\s*\[ci-client,\s*ci-workspace\]/);
    assert.match(
      workflow,
      /bash scripts\/checks\/lint\.sh \$\{\{ matrix\.shard \}\}/,
    );
  }
  // The pattern above finds only `run: pnpm` lines, and this job runs `node`.
  assert.match(
    read("../.github/actions/distribution-builds/action.yml"),
    /run: node scripts\/ci\/build-distributions\.mjs --targets /,
  );
  assert.ok(
    ran.some((line) =>
      line.includes("scripts/ci/build-distributions.mjs --targets"),
    ),
    ran.join("\n"),
  );
  // The contributor check runs or names each part of the maintainer's project
  // checks. Handle a new part in `planChecks` before you add it here.
  assert.deepEqual(scripts["ci:local:project"]!.split(" && "), [
    "if [ -f memex-version.json ]; then pnpm run memex:sync check-publish; fi",
  ]);
});
