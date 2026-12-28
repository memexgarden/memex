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
import {
  backendFiles,
  blackBoxGroups,
  exclusions,
  extensionParts,
} from "./ci/black-box-groups.mjs";
import {
  formatSummary,
  joinGroups,
  readGroup,
} from "./ci/black-box-results.mjs";
import { extensionParts as splitExtensionSuite } from "../testing/e2e/extension/namespace.ts";
import {
  foldersWithoutGroup,
  webGroups,
} from "../testing/e2e/scripts/web-groups.mjs";

const source = readFileSync(
  new URL("../.github/workflows/black-box-schedule.yml", import.meta.url),
  "utf8",
);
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
  const run = [...extensionParts.values()].flatMap((parts) =>
    splitExtensionSuite({ E2E_EXTENSION_PARTS: parts.join(",") }).flatMap(
      (part) => part.files,
    ),
  );
  const scenarios = readdirSync(
    new URL("../testing/e2e/scenarios/extension", import.meta.url),
    { recursive: true, encoding: "utf8" },
  )
    .filter((file) => file.endsWith(".e2e.ts"))
    .map((file) => `scenarios/extension/${file.replaceAll(path.sep, "/")}`);
  assert.deepEqual(run.toSorted(), scenarios.toSorted());
});

test("the workflow runs every group, and never for a pull request", () => {
  const triggers = source.slice(
    source.indexOf("\non:"),
    source.indexOf("\npermissions:"),
  );
  assert.deepEqual(triggers.match(/^ {2}\w+(?=:)/gm), [
    "  schedule",
    "  workflow_dispatch",
  ]);
  const options = /options:\s*\[([^\]]+)\]/.exec(source)?.[1];
  assert.deepEqual(options?.match(/[\w-]+/g), ["all", ...blackBoxGroups]);
  assert.ok(source.includes(`'${JSON.stringify(blackBoxGroups)}'`));
  assert.ok(source.includes(`'${blackBoxGroups.join(" ")}'`));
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
  const [results, notify] = source.split("\n  notify:");
  assert.ok(results && notify);
  assert.doesNotMatch(results, /: write/);
  assert.match(results, /suite: \$\{\{ steps\.join\.outcome \}\}/);
  assert.ok(
    results.includes(
      "github.event_name == 'schedule' && secrets.BLACK_BOX_WEBHOOK_URL",
    ),
  );
  assert.match(notify, /if: \$\{\{ always\(\)/);
  assert.match(notify, /issues: write/);
  assert.match(notify, /needs\.results\.outputs\.suite/);
  assert.doesNotMatch(notify, /secrets\.|actions: read/);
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
    source.indexOf("\n  results:"),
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

test("the full run on main includes Android in the join outcome", () => {
  const android = source.slice(
    source.indexOf("\n  android:"),
    source.indexOf("\n  black-box:"),
  );
  assert.match(
    android,
    /github.ref == 'refs\/heads\/main' && \(inputs.group \|\| 'all'\) == 'all'/,
  );
  assert.match(android, /runs-on: ubuntu-latest/);
  assert.match(android, /uses: .\/.github\/actions\/android-e2e/);
  assert.match(source, /needs: \[black-box, android\]/);
  assert.match(source, /ANDROID_RESULT: .*needs.android.result/);
  const phone = { name: "android", runs: passedGroup.runs };
  for (const jobResult of ["success", "skipped", "failure", "cancelled"]) {
    const joined = joinGroups({
      groups: [passedGroup, { ...phone, jobResult }],
      scenarioFiles: [],
    });
    assert.equal(joined.passed, jobResult === "success");
    assert.equal(joined.summary.passed, 2);
    if (!joined.passed)
      assert.match(formatSummary(joined), /android ended with an error/);
  }
  assert.equal(
    joinGroups({
      groups: [{ name: "android", runs: [], jobResult: "success" }],
      scenarioFiles: [],
    }).passed,
    false,
  );
});

test("store and OTA releases use the same unfiltered Android tests", () => {
  const read = (file: string) =>
    readFileSync(new URL("../.github/" + file, import.meta.url), "utf8");
  const action = read("actions/android-e2e/action.yml");
  assert.match(action, /script: pnpm run test:e2e:mobile$/m);
  const store = read("workflows/release-mobile-native-android.yml");
  assert.match(
    store,
    /uses: .\/.github\/actions\/android-e2e[\s\S]*store-build: "true"[\s\S]*build-android-release.sh/,
  );
  const ota = read("workflows/release-mobile-ota.yml");
  assert.match(
    ota,
    /android:[\s\S]*ref: \$\{\{ inputs.sha \}\}[\s\S]*uses: .\/.github\/actions\/android-e2e[\s\S]*publish:[\s\S]*needs: \[select, android\]/,
  );
});
