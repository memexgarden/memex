import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { cp, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { commitAll, repoRoot } from "./agent-review-fixtures.ts";
import {
  localRepository,
  localReview,
  modelCalls,
} from "./agent-review-local-fixture.ts";
import { hasCaptures, recordCaptures } from "./dev/ui-evidence-cache.mjs";
import { planFor } from "./dev/ui-plan.mjs";
import { report } from "./dev/release-timing.mjs";
import registration from "../testing/performance.project.mjs";

const file = "client/src/features/landing-page/ui/hero-preview.tsx";
const pricing = "client/src/features/entitlements/ui/credit-price-rows.ts";

test("only static presentation gets the small UI plan", async () => {
  const before = '<div className="bg-background flex" onClick={go}>demo</div>';
  const check = (after: string) => planFor([{ file, before, after }]);
  assert.equal(
    (await check(before.replace("demo", "preview"))).risk,
    "cosmetic",
  );
  assert.equal(
    (await check(before.replace("bg-background", "bg-muted"))).risk,
    "cosmetic",
  );
  assert.equal((await check(before.replace("flex", "grid"))).risk, "layout");
  assert.equal((await check(before.replace("{go}", "{buy}"))).risk, "standard");
  assert.equal(
    (await check(before.replace('"bg-background flex"', "{getClasses()}")))
      .risk,
    "standard",
  );
  assert.equal(
    (
      await planFor([
        { file, before, after: before },
        { file: "server/functions/save.ts" },
      ])
    ).risk,
    "standard",
  );
  assert.deepEqual(await planFor([{ file: pricing }]), {
    risk: "standard",
    sections: ["pricing"],
  });
  assert.deepEqual(await planFor([{ file }]), {
    risk: "standard",
    sections: ["hero-preview"],
  });
  assert.deepEqual(await planFor([{ file: "scripts/dev/verify-ui.mjs" }]), {
    risk: "standard",
    sections: ["hero-preview", "pricing"],
  });
  assert.deepEqual(await planFor([]), { risk: "standard", sections: [] });
});

test("capture the phone frame and pricing receipt when their inputs change", async () => {
  const result = await planFor([
    {
      file: "client/src/features/landing-page/ui/assets/iphone-16-pro-max.webp",
    },
    { file: "client/src/features/landing-page/ui/integration-services.ts" },
    {
      file: "client/src/features/entitlements/ui/credits-pricing-card/receipt.ts",
    },
  ]);
  assert.deepEqual(result, {
    risk: "standard",
    sections: ["hero-preview", "pricing"],
  });
});

test("capture reuse requires matching inputs and every original artifact", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "landing-captures-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const receipt = join(dir, "verified.json");
  const image = join(dir, "tab.png");
  const manifest = join(dir, "manifest.json");
  const inputs = "checkout, base, plan and platform";
  assert.equal(hasCaptures(receipt, inputs), false);
  await writeFile(image, "image");
  await writeFile(manifest, "measurements");
  recordCaptures(receipt, inputs, [manifest, image]);
  assert.equal(hasCaptures(receipt, inputs), true);
  assert.equal(hasCaptures(receipt, "changed"), false);
  await writeFile(image, "edited");
  assert.equal(hasCaptures(receipt, inputs), false);
  await writeFile(image, "image");
  await rm(manifest);
  assert.equal(hasCaptures(receipt, inputs), false);
  await writeFile(receipt, "{");
  assert.equal(hasCaptures(receipt, inputs), false);
});

test("marketing edits leave dashboard inputs stable, including in a mixed change", () => {
  const files = execFileSync(
    "git",
    [
      "ls-files",
      "--",
      ...registration.paths.include,
      ...registration.paths.exclude.map((path: string) => ":(exclude)" + path),
    ],
    { encoding: "utf8" },
  ).split("\n");
  for (const path of [
    file,
    pricing,
    "client/src/features/entitlements/ui/website-pricing.tsx",
  ])
    assert.ok(!files.includes(path), path);
  for (const path of [
    "client/src/features/landing-page/utils/preview-pages.ts",
    "client/src/features/core/ui/theme.css",
    "common/src/features/usage-pricing/types.ts",
  ])
    assert.ok(files.includes(path), path);
});

test("release timings separate overlapping phases and unrelated revisions", () => {
  const result = report(
    [
      { run: "old/1", name: "old", start: 0, end: 3400, status: 0 },
      { run: "new/2", name: "review", start: 100, end: 3100, status: 1 },
      { run: "new/2", name: "queue", start: 0, end: 2000, status: 0 },
    ],
    "new",
  );
  assert.doesNotMatch(result, /old/);
  assert.match(result, /queue +2.0s +ok\n.*review +3.0s +exit 1/);
});

test("overlapping reviews share the writer and rerun models only for changed code", async (t) => {
  const repo = await localRepository(t);
  for (const file of [
    "dev/review-once.mjs",
    "dev/release-timing.mjs",
    "../testing/e2e/scripts/folder-lock.mjs",
  ]) {
    await cp(
      join(repoRoot, "scripts", file),
      join(repo.directory, "scripts", file),
    );
  }
  const script = "dev/review-once.mjs";
  await writeFile(
    join(repo.directory, "scripts/race.mjs"),
    `
 import {spawn} from "node:child_process";
 import {once} from "node:events";
 await Promise.all([1,2].map(async ()=>{
   const child=spawn(process.execPath,["scripts/dev/review-once.mjs"],{stdio:"inherit"});
   const [status]=await once(child,"exit");
   if(status!==0)process.exitCode=1;
 }));
 `,
  );
  commitAll(repo.directory, "Run concurrent reviews");
  const first = await localReview({ repo, script: "race.mjs" });
  assert.equal(first.status, 0, first.output);
  assert.equal(modelCalls(first).length, 2, first.output);
  assert.match(first.output, /already checked/);
  const same = await localReview({ repo, script });
  assert.equal(same.status, 0, same.output);
  assert.equal(modelCalls(same).length, 0);
  const body = "The updated PR description.";
  const text = await localReview({ repo, script, body });
  assert.equal(text.status, 0, text.output);
  assert.equal(modelCalls(text).length, 0);
  await writeFile(
    join(repo.directory, "src/new.ts"),
    "export const changed = true;",
  );
  commitAll(repo.directory, "Change the code");
  const changed = await localReview({ repo, script, body });
  assert.equal(changed.status, 0, changed.output);
  // A small fix after a review by both models goes to one model.
  assert.equal(modelCalls(changed).length, 1, changed.output);
  assert.match(changed.output, /A small follow-up/);
});
