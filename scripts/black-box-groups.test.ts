import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "yaml";
import {
  backendFiles,
  blackBoxGroups,
  exclusions,
  extensionGroupEnv,
  extensionParts,
} from "./ci/black-box-groups.mjs";
import {
  formatSummary,
  joinGroups,
  readGroup,
} from "./ci/black-box-results.mjs";
import {
  extensionParts as splitExtensionSuite,
  resolveExtensionWeightsMode,
} from "../testing/e2e/extension/namespace.ts";
import {
  foldersWithoutGroup,
  webGroups,
} from "../testing/e2e/scripts/web-groups.mjs";

const readWorkflow = (name: string) =>
  readFileSync(
    new URL(`../.github/workflows/${name}`, import.meta.url),
    "utf8",
  );
const schedule = readWorkflow("black-box-schedule.yml");
/** The jobs, which the schedule and each release share. */
const source = readWorkflow("black-box-run.yml");
const counts = (values: Record<string, number>) => ({
  discovered: 9,
  selected: 0,
  executed: 0,
  passed: 0,
  failed: 0,
  interrupted: 0,
  flaky: 0,
  skipped: 0,
  ...values,
});
const passedGroup = {
  name: "content",
  computer: {
    passed: true,
    runner: "linux",
    seconds: 60,
    peakMemoryGb: 8,
    peakDiskGb: 70,
    addedDiskGb: 1,
  },
  runs: [
    {
      summary: counts({ selected: 1, executed: 1, passed: 1 }),
      results: [{ file: "a.e2e.ts", titlePath: ["works"], status: "passed" }],
    },
  ],
};

test("each scenario folder has a group, and each named file exists", () => {
  assert.deepEqual(foldersWithoutGroup(), []);
  for (const file of [...backendFiles, ...exclusions.map(({ what }) => what)]) {
    assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file);
  }
});

test("web jobs use two workers and seed only the presets their scenarios read or copy", () => {
  const assigned = new Set<string>();
  for (const { ns, workers, folders, seed } of webGroups) {
    assert.equal(workers, 2, ns);
    const presets = new Set<string>();
    for (const folder of folders.split(" ")) {
      assert.ok(!assigned.has(folder), folder);
      assigned.add(folder);
      const dir = new URL(
        `../testing/e2e/scenarios/${folder}/`,
        import.meta.url,
      );
      for (const file of readdirSync(dir, {
        recursive: true,
        withFileTypes: true,
      })) {
        if (!file.name.endsWith(".ts")) continue;
        const code = readFileSync(
          path.join(file.parentPath, file.name),
          "utf8",
        );
        for (const [, preset] of code.matchAll(
          /accounts\.(?:seeded|copy)\(\s*"([^"]+)"/g,
        )) {
          presets.add(preset!);
        }
      }
    }
    assert.deepEqual(seed.toSorted(), [...presets].toSorted(), ns);
  }
});

test("the extension jobs together run every extension scenario exactly once", () => {
  const scenarios = readdirSync(
    new URL("../testing/e2e/scenarios/extension", import.meta.url),
    { recursive: true, encoding: "utf8" },
  )
    .filter((file) => file.endsWith(".e2e.ts"))
    .map((file) => `scenarios/extension/${file.replaceAll(path.sep, "/")}`);
  for (const mode of ["ci", "local"] as const) {
    const run = [...extensionParts.values()].flatMap((parts) =>
      splitExtensionSuite({
        E2E_EXTENSION_PARTS: parts.join(","),
        E2E_EXTENSION_WEIGHTS: mode,
      }).flatMap((part) => part.files),
    );
    assert.deepEqual(run.toSorted(), scenarios.toSorted(), mode);
  }
});

test("extension jobs pass CI weights and their assigned parts in the runner environment", () => {
  const parts = extensionParts.get("extension-shared-1")!;
  const env = extensionGroupEnv({
    namespace: "bb-ext",
    portOffset: "4100",
    baseUrl: "http://127.0.0.1:4100",
    parts,
    outputDir: "/tmp/bb-ext",
  });
  assert.equal(env.E2E_EXTENSION_WEIGHTS, "ci");
  assert.equal(resolveExtensionWeightsMode(env), "ci");
  assert.equal(env.E2E_EXTENSION_PARTS, parts.join(","));
  assert.deepEqual(
    splitExtensionSuite(env).map((part) => part.name),
    parts,
  );
});

test("the workflow runs every group, and only extension groups for a pull request", () => {
  const triggers = (text: string) =>
    text
      .slice(text.indexOf("\non:"), text.indexOf("\npermissions:"))
      .match(/^ {2}\w+(?=:)/gm);
  assert.deepEqual(triggers(source), ["  workflow_call"]);
  assert.deepEqual(triggers(schedule), ["  schedule", "  workflow_dispatch"]);
  const callers = readdirSync(new URL("../.github/workflows", import.meta.url))
    .filter((name) =>
      readWorkflow(name).includes("workflows/black-box-run.yml"),
    )
    .toSorted();
  assert.deepEqual(callers, [
    "black-box-schedule.yml",
    "ci.yml",
    "release-pipeline.yml",
  ]);
  const { extension } = parse(readWorkflow("ci.yml")).jobs;
  assert.equal(
    extension.with.groups,
    "${{ needs.plan.outputs.extension-groups }}",
  );
  assert.deepEqual(extension.permissions, {
    contents: "read",
    actions: "read",
  });
  assert.ok(!("secrets" in extension) && !("concurrency" in extension));
  const options = /options:\s*\[([^\]]+)\]/.exec(schedule)?.[1];
  assert.deepEqual(options?.match(/[\w-]+/g), ["all", ...blackBoxGroups]);
  const all = JSON.stringify(blackBoxGroups);
  assert.ok(schedule.includes(`'${all}'`));
  assert.ok(source.includes(`default: >-\n          ${all}\n`));
});

test("all runs share one Stripe account, so only one runs at a time", () => {
  const callers = [
    parse(schedule).jobs.suite,
    parse(readWorkflow("release-pipeline.yml")).jobs.suite,
  ];
  for (const { concurrency } of callers) {
    assert.deepEqual(concurrency, {
      group: "black-box-${{ github.ref }}",
      queue: "max",
    });
  }
  // A later start never cancels a waiting one.
  assert.equal(parse(schedule).concurrency.queue, "max");
});

test("no job runs code of a commit from outside main", () => {
  const jobs = Object.entries(parse(source).jobs);
  assert.deepEqual(
    jobs.map(([name]) => name),
    ["black-box", "join"],
  );
  for (const [name, job] of jobs) {
    const [checkout, onMain] = (job as { steps: any[] }).steps;
    assert.equal(checkout.with.ref, "${{ inputs.sha || github.sha }}", name);
    assert.equal(checkout.with["fetch-depth"], 0, name);
    assert.equal(onMain.if, "${{ inputs.sha != '' }}", name);
    assert.match(onMain.run, /merge-base --is-ancestor HEAD origin\/main/);
    assert.match(onMain.run, /exit 1/);
  }
});

test("the job pins Node before hashing the build and uses CI's compiler key", () => {
  const setup = source.indexOf("uses: ./.github/actions/setup-ci-deps");
  assert.ok(
    setup >= 0 && setup < source.indexOf("backend-namespace.mjs build-key"),
  );
  const build = readFileSync(
    new URL("../.github/actions/test-build/action.yml", import.meta.url),
    "utf8",
  );
  const key = build.match(/key: react-compiler-.+/)?.[0];
  assert.ok(key);
  assert.ok(source.includes(key.replace("steps.prefixes", "steps.build-key")));
});

test("only the issue job has write access and it uses the join outcome", () => {
  const [results, notify] = schedule.split("\n  notify:");
  assert.ok(results && notify);
  assert.doesNotMatch(source, /: write/);
  assert.doesNotMatch(results, /: write/);
  assert.match(source, /suite: \$\{\{ steps\.join\.outcome \}\}/);
  assert.match(source, /value: \$\{\{ jobs\.join\.outputs\.suite \}\}/);
  assert.ok(
    results.includes(
      "github.event_name == 'schedule' && secrets.BLACK_BOX_WEBHOOK_URL",
    ),
  );
  assert.match(notify, /if: \$\{\{ always\(\)/);
  assert.match(notify, /issues: write/);
  assert.match(notify, /needs\.suite\.outputs\.suite/);
  assert.doesNotMatch(notify, /secrets\.|actions: read/);
  // A single group or an older commit says nothing about `main`.
  for (const job of ["results", "notify"]) {
    assert.match(
      parse(schedule).jobs[job].if,
      /'refs\/heads\/main' && \(inputs\.group \|\| 'all'\) == 'all' && !inputs\.sha/,
    );
  }
});

test("only Stripe jobs on main get the test key", () => {
  assert.ok(
    webGroups
      .find(({ ns }) => ns === "library")
      ?.folders.split(" ")
      .includes("entitlements"),
  );
  const steps = source.slice(
    source.indexOf("\n  black-box:"),
    source.indexOf("\n  join:"),
  );
  const uses = steps.match(/\$\{\{[^}]*secrets\.[^}]*\}\}/g) ?? [];
  assert.deepEqual(uses, [
    "${{ github.ref == 'refs/heads/main' && (matrix.group == 'library' || matrix.group == 'backend') && secrets.E2E_STRIPE_SECRET_KEY || '' }}",
  ]);
});

test("the joined report passes only when everything ran and passed", () => {
  const join = (groups: unknown[], scenarioFiles = ["a.e2e.ts"]) =>
    joinGroups({ groups, scenarioFiles });
  assert.equal(join([passedGroup]).passed, true);

  const missingFile = join([passedGroup], ["a.e2e.ts", "b.e2e.ts"]);
  assert.equal(missingFile.passed, false);
  assert.match(formatSummary(missingFile), /b\.e2e\.ts did not run/);

  const missingGroup = join([passedGroup, { name: "ai", runs: [] }]);
  assert.equal(missingGroup.passed, false);
  assert.match(formatSummary(missingGroup), /The group ai has no report/);

  const crashed = join([
    { ...passedGroup, computer: { ...passedGroup.computer, passed: false } },
  ]);
  assert.equal(crashed.passed, false);
  assert.match(formatSummary(crashed), /content ended with an error/);

  const empty = join([
    passedGroup,
    {
      ...passedGroup,
      name: "ai",
      runs: [{ summary: counts({}), results: [] }],
    },
  ]);
  assert.equal(empty.passed, false);
  assert.match(formatSummary(empty), /A part of the group ai ran no test/);

  const failed = join([
    passedGroup,
    {
      name: "ai",
      runs: [
        {
          summary: counts({ selected: 1, executed: 1, failed: 1 }),
          results: [
            { file: "c.e2e.ts", titlePath: ["answers"], status: "failed" },
          ],
        },
      ],
    },
  ]);
  assert.equal(failed.passed, false);
  assert.equal(failed.summary.selected, 2);
  assert.match(formatSummary(failed), /`c\.e2e\.ts`: answers/);

  const known = join([
    {
      ...passedGroup,
      runs: [
        {
          summary: counts({ selected: 1, executed: 1, passed: 1 }),
          results: [
            {
              file: "a.e2e.ts",
              titlePath: ["saves"],
              status: "passed",
              expectedFailure: { reason: "needs a key" },
            },
          ],
        },
      ],
    },
  ]);
  assert.match(formatSummary(known), /`a\.e2e\.ts`: saves \(needs a key\)/);
});

test("extension reports name their files from the repository root", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "black-box-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "extension-fresh"));
  const result = { titlePath: ["works"], status: "passed" };
  writeFileSync(
    path.join(dir, "extension-fresh/report.json"),
    JSON.stringify({
      run: {
        summary: counts({ selected: 1, passed: 1 }),
        results: [
          { ...result, file: "scenarios/extension/a.e2e.ts", selected: true },
          { ...result, file: "scenarios/extension/b.e2e.ts", selected: false },
        ],
      },
    }),
  );
  assert.deepEqual(
    readGroup(dir).runs[0]?.results.map(({ file }) => file),
    ["testing/e2e/scenarios/extension/a.e2e.ts"],
  );
});

test("black-box-schedule.yml leaves Android tests to release-daily.yml", () => {
  assert.doesNotMatch(source, /^\s{2}android:/m);
  assert.doesNotMatch(source, /black-box-group-android/);
  assert.doesNotMatch(source, /ANDROID_RESULT/);
  assert.match(source, /needs: black-box\n/);
});

test("store and daily releases use the same unfiltered Android tests", () => {
  const read = (file: string) =>
    readFileSync(new URL("../.github/" + file, import.meta.url), "utf8");
  const action = read("actions/android-e2e/action.yml");
  assert.match(action, /script: pnpm run test:e2e:mobile$/m);
  const store = read("workflows/release-mobile-native-android.yml");
  assert.match(
    store,
    /uses: .\/.github\/actions\/android-e2e[\s\S]*store-build: "true"[\s\S]*build-android-release.sh/,
  );
  const daily = read("workflows/release-daily.yml");
  assert.match(
    daily,
    /android:[\s\S]*ref: \$\{\{ needs.prepare.outputs.sha \}\}[\s\S]*uses: .\/.github\/actions\/android-e2e[\s\S]*dispatch:[\s\S]*needs: \[prepare, android, ios\]/,
  );
});
