import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { parse } from "yaml";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf8");

const workflowText = read(".github/workflows/ci.yml");
const workflow = parse(workflowText) as {
  "run-name": string;
  concurrency: { group: string; "cancel-in-progress": boolean };
  jobs: Record<
    string,
    {
      name?: string;
      needs?: string | string[];
      if?: string;
      outputs?: Record<string, string>;
      steps?: { name?: string; id?: string; if?: string }[];
    }
  >;
};
const findMarkers = parse(
  read(".github/actions/memex-find-markers/action.yml"),
) as {
  runs: {
    steps: {
      id?: string;
      env?: Record<string, string>;
    }[];
  };
};
const ciPlan = parse(read(".github/actions/ci-plan/action.yml")) as {
  outputs: Record<string, { value: string }>;
  runs: { steps: { id?: string; if?: string }[] };
};

const REDUCED_JOBS = [
  "plan",
  "checks",
  "tests",
  "server-unit-tests",
  "mobile-provider-tests",
  "backend-tests",
  "passed",
];
const FULL_ONLY_JOBS = [
  "lint",
  "scripts",
  "build",
  "distributions",
  "self-hosted",
  "extension",
  "landing-evidence",
  "browser-tests",
  "live-start",
  "browser",
];
const ALL_JOBS = Object.keys(workflow.jobs);

function evalExpression(
  template: string,
  env: Record<string, unknown>,
): string {
  const context = createContext(
    {
      ...env,
      always: () => true,
      cancelled: () => false,
      contains: (items: string[] | undefined, name: string) =>
        Array.isArray(items) && items.includes(name),
      startsWith: (value: string, prefix: string) => value.startsWith(prefix),
      format: (pattern: string, value: string) => pattern.replace("{0}", value),
    },
    { codeGeneration: { strings: false, wasm: false } },
  );
  return template.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, expression: string) => {
    const js = expression
      .replaceAll(".labels.*.name", ".labels")
      .replace(/\bneeds\.\*\.result\b/g, "needResults")
      .replace(/\bneeds\.([\w-]+)/g, 'needs["$1"]')
      .replace(/\.outputs\.([\w-]+)/g, '.outputs["$1"]');
    return String(runInContext(js, context, { timeout: 100 }));
  });
}

function simulateWorkflow({
  action,
  draft = false,
  labels = [],
  label,
  attempt = 1,
  fork = false,
  draftPassed = false,
  queuePassed = false,
}: {
  action: string;
  draft?: boolean;
  labels?: string[];
  label?: string;
  attempt?: number;
  fork?: boolean;
  draftPassed?: boolean;
  queuePassed?: boolean;
}) {
  const queue = action === "queue-push";
  const push = action === "push" || queue;
  const github = {
    repository: "org/repo",
    run_attempt: attempt,
    event_name: push ? "push" : "pull_request",
    event: {
      action: push ? undefined : action,
      pull_request: {
        draft: push ? undefined : draft,
        labels,
        head: { repo: { full_name: fork ? "fork/repo" : "org/repo" } },
      },
      label: { name: label },
    },
    workflow: "CI",
    ref: queue
      ? "refs/heads/gh-readonly-queue/main/pr-1"
      : push
        ? "refs/heads/main"
        : "refs/pull/1/merge",
    run_id: 123,
  };
  const needs: Record<
    string,
    { result: string; outputs: Record<string, string> }
  > = {};
  const steps = {
    draft: { outputs: { passed: "" } },
    queue: { outputs: { passed: "" } },
    plan: { outputs: { "checks-and-lint-passed": "" } },
  };
  const ranJobs: string[] = [];
  const checkNames: Record<string, string> = {};

  for (const jobId of ALL_JOBS) {
    const job = workflow.jobs[jobId]!;
    const deps =
      typeof job.needs === "string"
        ? [job.needs]
        : Array.isArray(job.needs)
          ? job.needs
          : [];
    const env = {
      github,
      needs,
      steps,
      matrix: { shard: "1/1" },
      needResults: deps.map((dep) => needs[dep]?.result ?? "skipped"),
    };
    if (job.name) {
      checkNames[jobId] = evalExpression(job.name, env);
    }
    const hasStatusFn = Boolean(
      job.if && /\b(always|cancelled)\(\)/.test(job.if),
    );
    const depsOk =
      hasStatusFn || deps.every((dep) => needs[dep]?.result === "success");
    const runs = depsOk && (!job.if || evalExpression(job.if, env) === "true");
    const outputs: Record<string, string> = {};
    if (runs && jobId === "plan") {
      outputs.reduced = evalExpression(job.outputs!.reduced!, env);
      // As in `plan-extension.ts`, for a change that reaches every group.
      outputs["extension-groups"] =
        outputs.reduced === "true" || (push && !queue)
          ? "[]"
          : '["extension-fresh","extension-shared-1","extension-shared-2"]';
      const draftStep = ciPlan.runs.steps.find((step) => step.id === "draft")!;
      if (evalExpression(draftStep.if!, env) === "true") {
        steps.draft.outputs.passed = draftPassed ? "true" : "";
      }
      const queueStep = ciPlan.runs.steps.find((step) => step.id === "queue")!;
      if (evalExpression(queueStep.if!, env) === "true") {
        steps.queue.outputs.passed = queuePassed ? "true" : "";
      }
      steps.plan.outputs["checks-and-lint-passed"] = evalExpression(
        ciPlan.outputs["checks-and-lint-passed"]!.value,
        env,
      );
      outputs["checks-and-lint-passed"] = evalExpression(
        job.outputs!["checks-and-lint-passed"]!,
        env,
      );
    }
    needs[jobId] = { result: runs ? "success" : "skipped", outputs };
    if (runs) ranJobs.push(jobId);
  }

  return {
    jobs: ranJobs,
    title: evalExpression(workflow["run-name"], { github, needs, steps }),
    group: evalExpression(workflow.concurrency.group, { github, needs, steps }),
    check: checkNames.passed!,
    allCheckNames: Object.values(checkNames),
  };
}

test("unlabelled drafts run the reduced set and can never emit CI passed or Draft CI", () => {
  for (const action of [
    "opened",
    "synchronize",
    "reopened",
    "converted_to_draft",
  ]) {
    for (const attempt of [1, 2]) {
      const reduced = simulateWorkflow({ action, draft: true, attempt });
      assert.deepEqual(
        reduced.jobs,
        REDUCED_JOBS,
        `${action} attempt ${attempt}`,
      );
      assert.equal(reduced.title, "Draft checks");
      assert.equal(reduced.check, "Draft checks passed");
      assert.ok(
        !reduced.allCheckNames.includes("CI passed"),
        "no job (running or skipped) may be named CI passed on a reduced run",
      );
      for (const skipped of FULL_ONLY_JOBS) {
        assert.ok(
          !reduced.jobs.includes(skipped),
          `reduced run must not include ${skipped}`,
        );
      }
    }
  }
});

test("ready PRs, labelled drafts, queue pushes and main run the full set without Rendering benchmark", () => {
  assert.ok(!("performance" in workflow.jobs));
  assert.doesNotMatch(workflowText, /Rendering benchmark|rendering-benchmark/);

  const labels = ["remote-babysit"];
  const reduced = simulateWorkflow({ action: "synchronize", draft: true });
  const draftCi = simulateWorkflow({
    action: "labeled",
    draft: true,
    label: "remote-babysit",
    labels,
  });
  const draftSync = simulateWorkflow({
    action: "synchronize",
    draft: true,
    labels,
  });
  const ready = simulateWorkflow({ action: "ready_for_review", labels });
  const push = simulateWorkflow({ action: "push" });
  const queue = simulateWorkflow({ action: "queue-push" });

  const nonPrFullJobs = ALL_JOBS.filter((job) => job !== "landing-evidence");
  assert.deepEqual(ready.jobs, ALL_JOBS);
  assert.deepEqual(draftCi.jobs, ALL_JOBS);
  assert.deepEqual(draftSync.jobs, ALL_JOBS);
  // A release tests the extension of `main`.
  const mainJobs = nonPrFullJobs.filter((job) => job !== "extension");
  assert.deepEqual(push.jobs, mainJobs);
  assert.deepEqual(queue.jobs, nonPrFullJobs);

  assert.equal(draftCi.title, "Draft CI");
  assert.equal(ready.check, "CI passed");
  assert.equal(draftCi.check, "CI passed");
  assert.equal(push.check, "CI passed");
  assert.equal(queue.check, "CI passed");

  // Reduced runs use a separate concurrency group so a late reduced run cannot
  // cancel Draft CI or ready runs.
  assert.equal(new Set([reduced.group, draftCi.group, ready.group]).size, 3);
  assert.notEqual(queue.group, push.group);

  // Ready run after passing Draft CI reuses Checks and Lint only.
  const reused = simulateWorkflow({
    action: "ready_for_review",
    labels,
    draftPassed: true,
  });
  assert.deepEqual(
    reused.jobs,
    ALL_JOBS.filter((job) => job !== "checks" && job !== "lint"),
  );

  // First merge queue run with proof reuses Checks and Lint only.
  const queueReused = simulateWorkflow({
    action: "queue-push",
    queuePassed: true,
  });
  assert.deepEqual(
    queueReused.jobs,
    nonPrFullJobs.filter((job) => job !== "checks" && job !== "lint"),
  );
  assert.equal(queueReused.check, "CI passed");

  // Reruns and pushes to main always run Checks and Lint.
  assert.deepEqual(
    simulateWorkflow({ action: "queue-push", attempt: 2, queuePassed: true })
      .jobs,
    nonPrFullJobs,
  );
  assert.deepEqual(
    simulateWorkflow({ action: "push", queuePassed: true }).jobs,
    mainJobs,
  );
});

test("ignored labels run nothing, cannot cancel active runs, and never emit CI passed", () => {
  for (const { draft, label } of [
    { draft: true, label: "other" },
    { draft: false, label: "other" },
    { draft: false, label: "remote-babysit" },
  ]) {
    const labels = ["remote-babysit", "other"];
    const active = simulateWorkflow({ action: "synchronize", draft, labels });
    const ignored = simulateWorkflow({
      action: "labeled",
      draft,
      labels,
      label,
    });
    assert.deepEqual(ignored.jobs, []);
    assert.equal(ignored.title, "Ignored label");
    assert.equal(ignored.check, "Ignored label");
    assert.ok(!ignored.allCheckNames.includes("CI passed"));
    assert.notEqual(ignored.group, active.group);
  }
});

test("main rejects selected markers while the merge queue accepts them", () => {
  const step = findMarkers.runs.steps.find(
    (entry) => entry.id === "lookup-main",
  );
  assert.ok(step?.env?.ALLOW_SELECTED);
  const allowForRef = (ref: string) =>
    evalExpression(step.env!.ALLOW_SELECTED!, { github: { ref } });
  assert.equal(allowForRef("refs/heads/main"), "false");
  assert.equal(allowForRef("refs/heads/gh-readonly-queue/main/pr-42"), "true");
  assert.equal(allowForRef("refs/heads/feature/other"), "false");
});

test("landing page evidence runs via its own composite action on full PRs and installs nothing when unchanged", () => {
  const actionText = read(".github/actions/landing-evidence/action.yml");
  const action = parse(actionText) as {
    runs: {
      steps: { name?: string; uses?: string; if?: string; run?: string }[];
    };
  };
  const steps = action.runs.steps;
  const planIndex = steps.findIndex((s) =>
    s.run?.includes("node scripts/dev/ui-plan.mjs"),
  );
  const depsIndex = steps.findIndex(
    (s) => s.uses === "./.github/actions/setup-ci-deps",
  );
  assert.ok(planIndex >= 0 && depsIndex > planIndex);
  for (const step of steps.slice(depsIndex)) {
    assert.ok(
      step.if?.includes("steps.landing.outputs.capture == 'true'") ||
        step.if?.includes("steps.evidence.outputs.artifact-url"),
      step.name,
    );
  }
  assert.match(actionText, /verify-ui\.mjs --changed/);
  assert.match(
    actionText,
    /landing-evidence-\$\{\{ github\.event\.pull_request\.head\.sha \}\}/,
  );
  assert.doesNotMatch(
    read(".github/actions/rendering-benchmark/action.yml"),
    /ui-plan\.mjs|verify-ui\.mjs|landing-evidence/,
  );
});

test("the passed gate enforces stage-2 jobs on reduced runs and all jobs on full runs", () => {
  const gateStep = workflow.jobs.passed!.steps!.find(
    (step) => step.name === "Fail unless each job passed",
  )!;
  const needed = workflow.jobs.passed!.needs as string[];
  const blocked = (
    results: Record<string, string>,
    planOutputs: Record<string, string>,
    eventName = "pull_request",
  ) => {
    const needs = Object.fromEntries(
      needed.map((job) => [
        job,
        { result: results[job] ?? "success", outputs: {} },
      ]),
    );
    needs.plan!.outputs = planOutputs;
    return (
      evalExpression(gateStep.if!, {
        github: { event_name: eventName },
        needs,
        needResults: Object.values(needs).map(({ result }) => result),
      }) === "true"
    );
  };

  const skippedFullOnly = Object.fromEntries(
    FULL_ONLY_JOBS.map((job) => [job, "skipped"]),
  );
  assert.equal(blocked(skippedFullOnly, { reduced: "true" }), false);
  assert.equal(
    blocked({ ...skippedFullOnly, checks: "skipped" }, { reduced: "true" }),
    true,
  );
  assert.equal(
    blocked({ ...skippedFullOnly, tests: "skipped" }, { reduced: "true" }),
    true,
  );
  assert.equal(
    blocked({ "browser-tests": "skipped" }, { reduced: "false" }),
    true,
  );
  assert.equal(blocked({ checks: "skipped" }, { reduced: "false" }), true);
  assert.equal(blocked({ lint: "skipped" }, { reduced: "false" }), true);
  assert.equal(
    blocked(
      { checks: "skipped", lint: "skipped" },
      { reduced: "false", "checks-and-lint-passed": "false" },
      "push",
    ),
    true,
  );
  assert.equal(
    blocked(
      { checks: "skipped", lint: "skipped" },
      { reduced: "false", "checks-and-lint-passed": "true" },
      "push",
    ),
    false,
  );
  for (const job of ["checks", "lint"]) {
    for (const state of ["failure", "cancelled"]) {
      assert.equal(
        blocked(
          { [job]: state },
          { reduced: "false", "checks-and-lint-passed": "true" },
          "push",
        ),
        true,
        `${job}=${state} must still block even when checks-and-lint-passed is true`,
      );
    }
  }
  assert.equal(blocked({ scripts: "skipped" }, { reduced: "false" }), true);
  assert.equal(
    blocked({ "landing-evidence": "skipped" }, { reduced: "false" }),
    true,
  );
  assert.equal(
    blocked({ "landing-evidence": "skipped" }, { reduced: "false" }, "push"),
    false,
  );
});

test("a selected extension group that failed, was cancelled or did not run blocks CI passed", () => {
  const { if: condition } = workflow.jobs.passed!.steps!.find(
    (step) => step.name === "Fail unless each job passed",
  )!;
  const needed = workflow.jobs.passed!.needs as string[];
  assert.ok(needed.includes("extension"));
  const blocked = (result: string, groups?: string) => {
    const needs = Object.fromEntries(
      needed.map((job) => [job, { result: "success", outputs: {} as object }]),
    );
    needs.extension!.result = result;
    needs.plan!.outputs = { reduced: "false", "extension-groups": groups };
    return evalExpression(condition!, {
      github: { event_name: "pull_request" },
      needs,
      needResults: Object.values(needs).map((need) => need.result),
    });
  };
  const selected = '["extension-shared-1"]';
  assert.equal(blocked("success", selected), "false");
  for (const result of ["failure", "cancelled", "skipped"]) {
    assert.equal(blocked(result, selected), "true", result);
  }
  assert.equal(blocked("skipped", "[]"), "false");
  // A plan without an answer is no permission to skip.
  assert.equal(blocked("skipped"), "true");
});
