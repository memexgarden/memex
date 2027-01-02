/* oxlint-disable no-console */
import { createHash } from "node:crypto";
import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchJson, fetchRunJobs } from "./actions-api.mjs";
import {
  buildGitHubHeaders,
  extractNextLink,
  parseRepository,
} from "./ledger.mjs";

const DEFAULT_API_BASE_URL = "https://api.github.com";
export const DAILY_WORKFLOW_FILE = "release-daily.yml";
export const DAILY_WORKFLOW_PATH = `.github/workflows/${DAILY_WORKFLOW_FILE}`;
export const PHONE_TEST_JOB_NAMES = Object.freeze({
  android: "Android phone tests",
  ios: "iPhone tests",
});
export const PREPARE_JOB_NAME = "Select commit and check iPhone test inputs";
export const IOS_CALLER_JOB_NAME = "iOS";
const IOS_SUB_JOB_NAMES = ["Build iOS test app", "Run iOS simulator tests"];
export const IOS_INPUTS_STEP_PREFIX = "iOS inputs hash: ";
export const TESTED_SHA_STEP_PREFIX = "Tested commit: ";
export const IOS_SKIPPED_STEP_NAME = "iPhone tests skipped (inputs unchanged)";

export function matchesJobName(jobName, expectedName) {
  if (typeof jobName !== "string") return false;
  return jobName === expectedName || jobName.endsWith(` / ${expectedName}`);
}

export function computeIosInputsHash({ mobileOtaIos, mobileNativeIos }) {
  if (typeof mobileOtaIos !== "string" || !mobileOtaIos) {
    throw new Error("Missing mobile-ota-ios hash for iOS inputs hash.");
  }
  if (typeof mobileNativeIos !== "string" || !mobileNativeIos) {
    throw new Error("Missing mobile-native-ios hash for iOS inputs hash.");
  }
  return createHash("sha256")
    .update(`mobile-ota-ios=${mobileOtaIos}\0mobile-native-ios=${mobileNativeIos}`)
    .digest("hex");
}

function extractStepValue(steps, prefix, pattern) {
  if (!Array.isArray(steps)) return null;
  for (const step of steps) {
    if (step?.conclusion !== "success" || typeof step?.name !== "string") continue;
    if (!step.name.startsWith(prefix)) continue;
    const value = step.name.slice(prefix.length).trim();
    if (pattern.test(value)) return value.toLowerCase();
  }
  return null;
}

export function extractIosInputsHashFromSteps(steps) {
  return extractStepValue(steps, IOS_INPUTS_STEP_PREFIX, /^[a-f0-9]{64}$/);
}

export function extractTestedShaFromSteps(steps) {
  return extractStepValue(steps, TESTED_SHA_STEP_PREFIX, /^[a-f0-9]{40}$/i);
}

function hasSuccessfulStep(steps, stepName) {
  return (
    Array.isArray(steps) &&
    steps.some((step) => step?.conclusion === "success" && step?.name === stepName)
  );
}

function findCompletedPhoneJob(jobs, expectedName) {
  for (const job of jobs) {
    if (!matchesJobName(job?.name, expectedName)) continue;
    if (job?.status !== "completed") continue;
    // Skipped or cancelled jobs must not count as pass or fail.
    if (
      job.conclusion === "success" ||
      job.conclusion === "failure" ||
      job.conclusion === "timed_out"
    ) {
      return job;
    }
  }
  return null;
}

function classifyBlockingConclusion(conclusion) {
  if (conclusion === "cancelled") return "cancelled";
  if (
    conclusion === "failure" ||
    conclusion === "timed_out" ||
    conclusion === "startup_failure"
  ) {
    return "failure";
  }
  return null;
}

function requireCompletedJob(job, runId, label) {
  if (job.status !== "completed") {
    throw new Error(`Phone tests run ${runId} "${label}" job is not completed (${job.status}).`);
  }
}

function checkIosSubJobs(subJobs, runId) {
  for (const sub of subJobs) {
    requireCompletedJob(sub, runId, sub.name);
    const blocked = classifyBlockingConclusion(sub.conclusion);
    if (blocked) return blocked;
  }
  return null;
}

function resolveRunAndroidResult(jobs, runId) {
  const label = PHONE_TEST_JOB_NAMES.android;
  const job = jobs.find((item) => matchesJobName(item?.name, label));
  if (!job) throw new Error(`Phone tests run ${runId} is missing the "${label}" job.`);
  requireCompletedJob(job, runId, label);
  if (job.conclusion === "success") return "success";
  const blocked = classifyBlockingConclusion(job.conclusion);
  if (blocked) return blocked;
  throw new Error(`Phone tests run ${runId} "${label}" ended with "${job.conclusion}".`);
}

function resolveRunIosResult(jobs, prepareJob, runId) {
  const subJobs = jobs.filter((item) =>
    IOS_SUB_JOB_NAMES.some((name) => matchesJobName(item?.name, name)),
  );
  const resultJob = jobs.find((item) =>
    matchesJobName(item?.name, PHONE_TEST_JOB_NAMES.ios),
  );
  if (resultJob) {
    requireCompletedJob(resultJob, runId, PHONE_TEST_JOB_NAMES.ios);
    if (resultJob.conclusion === "success") return "success";
    const blocked = classifyBlockingConclusion(resultJob.conclusion);
    if (blocked) return blocked;
    if (resultJob.conclusion === "skipped") {
      return checkIosSubJobs(subJobs, runId) ?? "skipped";
    }
    throw new Error(`Phone tests run ${runId} "${PHONE_TEST_JOB_NAMES.ios}" ended with "${resultJob.conclusion}".`);
  }
  if (subJobs.length > 0) {
    const blocked = checkIosSubJobs(subJobs, runId);
    if (blocked) return blocked;
    throw new Error(`Phone tests run ${runId} ran iOS jobs without "${PHONE_TEST_JOB_NAMES.ios}".`);
  }
  const callerJob = jobs.find((item) => item?.name === IOS_CALLER_JOB_NAME);
  if (callerJob) {
    requireCompletedJob(callerJob, runId, IOS_CALLER_JOB_NAME);
    if (callerJob.conclusion === "skipped") return "skipped";
    const blocked = classifyBlockingConclusion(callerJob.conclusion);
    if (blocked) return blocked;
    throw new Error(`Phone tests run ${runId} "${IOS_CALLER_JOB_NAME}" ended with "${callerJob.conclusion}".`);
  }
  if (hasSuccessfulStep(prepareJob?.steps, IOS_SKIPPED_STEP_NAME)) return "skipped";
  throw new Error(`Phone tests run ${runId} has neither "${PHONE_TEST_JOB_NAMES.ios}" nor an unchanged-inputs skip marker.`);
}

export async function inspectPhoneTestsRun({
  runId,
  expectedSha,
  repository = process.env.GITHUB_REPOSITORY,
  token = process.env.GITHUB_TOKEN,
  apiBaseUrl = DEFAULT_API_BASE_URL,
  fetchImpl = globalThis.fetch,
}) {
  const normalizedRunId = String(runId ?? "").trim();
  if (!/^\d+$/.test(normalizedRunId)) {
    throw new Error(`Invalid phone_tests_run "${normalizedRunId}": expected numeric run ID.`);
  }
  const normalizedSha = String(expectedSha ?? "").trim().toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(normalizedSha)) {
    throw new Error(`Invalid expected SHA "${expectedSha ?? ""}" for phone_tests_run.`);
  }

  const { owner, repo } = parseRepository(repository);
  const headers = buildGitHubHeaders(token);
  const runUrl = `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${encodeURIComponent(normalizedRunId)}`;
  const { data: run } = await fetchJson(fetchImpl, runUrl, headers);

  if (run?.path !== DAILY_WORKFLOW_PATH) {
    throw new Error(`Refusing phone_tests_run ${normalizedRunId}: expected "${DAILY_WORKFLOW_PATH}", got "${run?.path ?? "unknown"}".`);
  }
  if (run?.head_branch !== "main") {
    throw new Error(`Refusing phone_tests_run ${normalizedRunId}: expected branch "main", got "${run?.head_branch ?? "unknown"}".`);
  }

  const jobs = await fetchRunJobs({ apiBaseUrl, owner, repo, runId: normalizedRunId, headers, fetchImpl });
  const prepareJob = jobs.find(
    (job) =>
      matchesJobName(job?.name, PREPARE_JOB_NAME) &&
      job?.status === "completed" &&
      job?.conclusion === "success",
  );
  const testedSha = extractTestedShaFromSteps(prepareJob?.steps);
  if (!testedSha) {
    throw new Error(`Refusing phone_tests_run ${normalizedRunId}: missing tested commit in "${PREPARE_JOB_NAME}".`);
  }
  if (testedSha !== normalizedSha) {
    throw new Error(`Refusing phone_tests_run ${normalizedRunId}: tested ${testedSha}, expected ${normalizedSha}.`);
  }

  return {
    runId: Number(normalizedRunId),
    runUrl: run?.html_url ?? null,
    testedSha,
    results: {
      android: resolveRunAndroidResult(jobs, normalizedRunId),
      ios: resolveRunIosResult(jobs, prepareJob, normalizedRunId),
    },
  };
}

function emptyPlatformResult(platform) {
  return {
    status: "none",
    runId: null,
    runUrl: null,
    headSha: null,
    jobName: null,
    ...(platform === "ios" ? { iosInputsHash: null } : {}),
  };
}

export async function inspectDailyPhoneTests({
  repository = process.env.GITHUB_REPOSITORY,
  token = process.env.GITHUB_TOKEN,
  apiBaseUrl = DEFAULT_API_BASE_URL,
  fetchImpl = globalThis.fetch,
  maxPages = 5,
} = {}) {
  try {
    const { owner, repo } = parseRepository(repository);
    const headers = buildGitHubHeaders(token);
    const found = { android: null, ios: null };
    let nextUrl = `${apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(DAILY_WORKFLOW_FILE)}/runs?branch=main&per_page=30`;

    for (let page = 0; page < maxPages && nextUrl; page += 1) {
      const { data, headers: resHeaders } = await fetchJson(
        fetchImpl,
        nextUrl,
        headers,
      );
      const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
      for (const run of runs) {
        if (run?.head_branch !== "main") continue;
        const jobs = await fetchRunJobs({
          apiBaseUrl,
          owner,
          repo,
          runId: run.id,
          headers,
          fetchImpl,
        });
        for (const platform of ["android", "ios"]) {
          if (found[platform]) continue;
          const job = findCompletedPhoneJob(jobs, PHONE_TEST_JOB_NAMES[platform]);
          if (!job) continue;
          found[platform] = {
            status: job.conclusion === "success" ? "success" : "failure",
            runId: run.id ?? null,
            runUrl: run.html_url ?? null,
            headSha: run.head_sha ?? null,
            jobName: job.name,
            ...(platform === "ios"
              ? { iosInputsHash: extractIosInputsHashFromSteps(job.steps) }
              : {}),
          };
        }
        if (found.android && found.ios) break;
      }
      if (found.android && found.ios) break;
      nextUrl = extractNextLink(resHeaders?.get?.("link") ?? null);
    }

    return {
      android: found.android ?? emptyPlatformResult("android"),
      ios: found.ios ?? emptyPlatformResult("ios"),
      error: null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      android: { ...emptyPlatformResult("android"), status: "error" },
      ios: { ...emptyPlatformResult("ios"), status: "error" },
      error: message,
    };
  }
}

export function resolvePhoneTestPauses({
  dailyStatus,
  currentRunResults = {},
  currentRunUrl = null,
  currentRunId = null,
}) {
  const paused = {};
  const warnings = [];
  const summaryLines = [];

  for (const platform of ["android", "ios"]) {
    const label = PHONE_TEST_JOB_NAMES[platform];
    const otaTarget = `mobile-ota-${platform}`;
    const nativeTarget = `mobile-native-${platform}`;
    const currentResult = currentRunResults[platform] || "";

    const platformStatus = dailyStatus?.[platform];
    const newerFailure =
      platformStatus?.status === "failure" && platformStatus.runId > currentRunId;
    if (currentResult === "success" && newerFailure) {
      const runUrl = platformStatus.runUrl ?? null;
      const reason = `a newer ${label} run failed${runUrl ? ` (${runUrl})` : ""}`;
      paused[otaTarget] = { reason, runUrl };
      paused[nativeTarget] = { reason, runUrl };
      warnings.push(`Blocking ${nativeTarget} and ${otaTarget}: ${reason}`);
      summaryLines.push(`- **${nativeTarget}**, **${otaTarget}**: ${reason}`);
      continue;
    }
    if (currentResult === "success" && !dailyStatus?.error) continue;

    if (currentResult === "failure" || currentResult === "cancelled") {
      const urlSuffix = currentRunUrl ? ` (${currentRunUrl})` : "";
      const reason = `${label} ${currentResult} in this daily run${urlSuffix}`;
      paused[otaTarget] = { reason, runUrl: currentRunUrl };
      paused[nativeTarget] = { reason, runUrl: currentRunUrl };
      warnings.push(
        `Blocking ${nativeTarget} and ${otaTarget}: ${reason}`,
      );
      summaryLines.push(
        `- **${nativeTarget}**, **${otaTarget}**: ${label} ${currentResult} in this daily run${currentRunUrl ? ` ([run](${currentRunUrl}))` : ""}`,
      );
      continue;
    }

    if (dailyStatus?.error || platformStatus?.status === "error") {
      const errorText = dailyStatus?.error || "unknown API error";
      const reason = `paused because daily ${label} status could not be read: ${errorText}`;
      paused[otaTarget] = { reason, runUrl: null };
      warnings.push(`Pausing ${otaTarget}: ${reason}`);
      summaryLines.push(
        `- **${otaTarget}**: paused because daily ${label} status could not be verified (\`${errorText}\`)`,
      );
      continue;
    }

    if (platformStatus?.status === "failure") {
      const runUrl = platformStatus.runUrl ?? null;
      const urlSuffix = runUrl ? ` (${runUrl})` : "";
      const reason = `paused because newest completed ${label} failed${urlSuffix}`;
      paused[otaTarget] = { reason, runUrl };
      warnings.push(`Pausing ${otaTarget}: ${reason}`);
      summaryLines.push(
        `- **${otaTarget}**: paused because newest completed ${label} failed${runUrl ? ` ([run](${runUrl}))` : ""}`,
      );
    }
  }

  return { paused, warnings, summaryLines };
}

export function shouldRunDailyIosTests({ dailyStatus, currentIosInputsHash }) {
  const ios = dailyStatus?.ios;
  if (dailyStatus?.error || ios?.status === "error") {
    return { shouldRun: true, reason: `Could not verify previous iPhone tests status (${dailyStatus?.error ?? "API error"}).` };
  }
  if (ios?.status === "failure") {
    return { shouldRun: true, reason: `Newest completed iPhone tests failed${ios.runUrl ? ` (${ios.runUrl})` : ""}.` };
  }
  if (ios?.status !== "success") {
    return { shouldRun: true, reason: "No completed iPhone tests run on main yet." };
  }
  if (!ios.iosInputsHash) {
    return { shouldRun: true, reason: "Last passed iPhone tests did not record iOS input hashes." };
  }
  if (ios.iosInputsHash !== currentIosInputsHash) {
    return { shouldRun: true, reason: "iOS app inputs (mobile-ota-ios or mobile-native-ios) changed since the last passed iPhone tests." };
  }
  return { shouldRun: false, reason: `iOS app inputs unchanged since passed iPhone tests${ios.runUrl ? ` (${ios.runUrl})` : ""}.` };
}

export function formatPhonePauseSummary(summaryLines) {
  if (!summaryLines.length) return "";
  return [
    "## Mobile release pauses",
    "",
    ...summaryLines,
    "",
  ].join("\n");
}

const CLI_FLAGS = {
  "--phone-tests-run": "phoneTestsRun",
  "--sha": "sha",
  "--out": "out",
  "--summary-file": "summaryFile",
  "--hashes-file": "hashesFile",
  "--github-output": "githubOutput",
};

function parseCliArgs(argv) {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") return { command: "help" };
  const parsed = {
    command,
    phoneTestsRun: "",
    sha: "",
    out: null,
    summaryFile: null,
    hashesFile: null,
    githubOutput: null,
  };
  for (let index = 0; index < rest.length; index += 1) {
    const key = CLI_FLAGS[rest[index]];
    if (!key) throw new Error(`Unknown argument: ${rest[index]}`);
    parsed[key] = rest[++index] ?? (key === "phoneTestsRun" || key === "sha" ? "" : null);
  }
  return parsed;
}

export async function evaluatePhoneTestCheck({
  phoneTestsRunId = "",
  sha = "",
  repository = process.env.GITHUB_REPOSITORY,
  token = process.env.GITHUB_TOKEN,
  apiBaseUrl = DEFAULT_API_BASE_URL,
  fetchImpl = globalThis.fetch,
} = {}) {
  const trimmedRunId = String(phoneTestsRunId ?? "").trim();
  const phoneTestsRun = trimmedRunId
    ? await inspectPhoneTestsRun({
        runId: trimmedRunId,
        expectedSha: sha,
        repository,
        token,
        apiBaseUrl,
        fetchImpl,
      })
    : null;
  const currentRunResults = phoneTestsRun?.results ?? { android: "", ios: "" };
  // Always read the newest results: a later run can fail after this one passed.
  const dailyStatus = await inspectDailyPhoneTests({
    repository,
    token,
    apiBaseUrl,
    fetchImpl,
  });
  const result = resolvePhoneTestPauses({
    dailyStatus,
    currentRunResults,
    currentRunUrl: phoneTestsRun?.runUrl ?? null,
    currentRunId: phoneTestsRun?.runId ?? null,
  });
  // A paused platform never skips its own tests, also when the status is unreadable.
  const canSkip = (platform) =>
    currentRunResults[platform] === "success" &&
    !(`mobile-ota-${platform}` in result.paused);
  const skipTests = { android: canSkip("android"), ios: canSkip("ios") };
  return { ...result, skipTests, phoneTestsRun, dailyStatus };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.command === "help") {
    console.error(
      "Usage:\n  node scripts/deploy/release/phone-test-status.mjs check [--phone-tests-run <id> --sha <sha>] [--out <file>] [--github-output <file>] [--summary-file <file>]\n  node scripts/deploy/release/phone-test-status.mjs ios-needed --hashes-file <file> [--github-output <file>] [--summary-file <file>]",
    );
    process.exit(0);
  }

  if (args.command === "check") {
    const check = await evaluatePhoneTestCheck({
      phoneTestsRunId: args.phoneTestsRun,
      sha: args.sha,
    });
    for (const warning of check.warnings) {
      console.log(`::warning::${warning}`);
    }
    if (args.githubOutput) {
      await appendFile(
        args.githubOutput,
        `skip_android_tests=${check.skipTests.android}\nskip_ios_tests=${check.skipTests.ios}\nandroid_ota_paused=${"mobile-ota-android" in check.paused}\nios_ota_paused=${"mobile-ota-ios" in check.paused}\n`,
      );
    }
    if (args.summaryFile && check.summaryLines.length > 0) {
      await appendFile(
        args.summaryFile,
        formatPhonePauseSummary(check.summaryLines),
      );
    }
    if (args.out) {
      await writeFile(args.out, JSON.stringify(check, null, 2));
    }
    console.log(JSON.stringify(check, null, 2));
  } else if (args.command === "ios-needed") {
    if (!args.hashesFile) {
      throw new Error("Provide --hashes-file <path>");
    }
    const hashes = JSON.parse(await readFile(args.hashesFile, "utf8"));
    const currentIosInputsHash = computeIosInputsHash({
      mobileOtaIos: hashes["mobile-ota-ios"],
      mobileNativeIos: hashes["mobile-native-ios"],
    });
    const dailyStatus = await inspectDailyPhoneTests();
    const decision = shouldRunDailyIosTests({
      dailyStatus,
      currentIosInputsHash,
    });
    if (args.githubOutput) {
      await appendFile(
        args.githubOutput,
        `run_ios_tests=${decision.shouldRun ? "true" : "false"}\nios_inputs_hash=${currentIosInputsHash}\n`,
      );
    }
    if (args.summaryFile) {
      await appendFile(
        args.summaryFile,
        `## Daily iPhone tests\n\n- **Run:** ${decision.shouldRun ? "yes" : "skipped"}\n- **Reason:** ${decision.reason}\n\n`,
      );
    }
    console.log(
      JSON.stringify({ ...decision, iosInputsHash: currentIosInputsHash, dailyStatus }, null, 2),
    );
  } else {
    throw new Error(`Unknown command "${args.command}". Use "check" or "ios-needed".`);
  }
}
