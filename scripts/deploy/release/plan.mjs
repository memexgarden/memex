/* oxlint-disable no-console */
import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGitIsAncestor } from "./select-commit.mjs";
import {
  assertKnownCadence,
  HOURLY_TARGET_IDS,
  PAUSED_TARGETS,
  RELEASE_TARGET_IDS,
  WORKFLOW_TARGETS,
} from "./targets.mjs";

/**
 * Targets whose live commit comes after `sha`. The daily release tests a
 * commit for a while, and an hourly release can ship a newer one meanwhile.
 */
export function findNewerLiveTargets({ ledger, sha, isAncestor }) {
  return new Set(
    Object.entries(ledger)
      .filter(
        ([, entry]) =>
          entry?.sha && entry.sha !== sha && isAncestor(sha, entry.sha),
      )
      .map(([targetId]) => targetId),
  );
}

const HOURLY_TARGET_SET = new Set(HOURLY_TARGET_IDS);

const NATIVE_TO_OTA_PAIR = [
  ["mobile-native-ios", "mobile-ota-ios"],
  ["mobile-native-android", "mobile-ota-android"],
];

/**
 * A rehearsal schedules every target, each on its own, so every release job
 * runs up to its publish step.
 *
 * @returns {{
 *   workflows: Record<string, Record<string, string>>,
 *   scheduled: Record<string, string>,
 *   dropped: { target: string, reason: string }[],
 *   deferred: { target: string, reason: string }[],
 *   needsNativePrepare: boolean,
 * }}
 */
export function planRelease({
  currentHashes,
  ledger = {},
  rehearsal = false,
  cadence = "all",
  pausedTargets = PAUSED_TARGETS,
  phonePausedTargets = {},
  newerLiveTargets = new Set(),
  selfHostedEnabled = true,
  waitForCandidate = false,
  preparedHash = "",
}) {
  assertKnownCadence(cadence);
  if (!currentHashes || typeof currentHashes !== "object") {
    throw new Error("currentHashes must be an object mapping targetId to hash");
  }
  const scheduled = {};
  const dropped = [];
  const deferred = [];
  const deferredNativeTargets = new Set();
  // The website deploys together with the self-hosted archive.
  const newerLive = new Set(newerLiveTargets);
  if (newerLive.has("web")) newerLive.add("self-hosted");
  if (newerLive.has("self-hosted")) newerLive.add("web");

  for (const targetId of RELEASE_TARGET_IDS) {
    const nextHash = currentHashes[targetId];
    if (typeof nextHash !== "string" || nextHash.length === 0) {
      throw new Error(
        `Missing computed hash for release target "${targetId}"`,
      );
    }
    const liveHash = ledger?.[targetId]?.hash ?? null;
    if (!rehearsal && liveHash === nextHash) continue;
    if (!rehearsal && targetId in pausedTargets) {
      dropped.push({
        target: targetId,
        reason: `paused, see ${pausedTargets[targetId]}`,
      });
      continue;
    }
    if (!rehearsal && newerLive.has(targetId)) {
      dropped.push({ target: targetId, reason: "a newer commit is live" });
      continue;
    }
    if (!rehearsal && targetId in phonePausedTargets) {
      dropped.push({
        target: targetId,
        reason: phonePausedTargets[targetId],
      });
      continue;
    }
    if (!rehearsal && cadence === "hourly" && !HOURLY_TARGET_SET.has(targetId)) {
      deferred.push({
        target: targetId,
        reason: "deferred to daily release (cadence: hourly)",
      });
      if (
        targetId === "mobile-native-ios" ||
        targetId === "mobile-native-android"
      ) {
        deferredNativeTargets.add(targetId);
      }
      continue;
    }
    scheduled[targetId] = nextHash;
  }

  // The website publishes the installer and stable manifest in one deployment.
  // Never replace a live channel with the unconfigured installer.
  if (!rehearsal && !selfHostedEnabled) {
    if (ledger["self-hosted"]) throw new Error("Cannot disable a live self-hosted release channel");
    delete scheduled["self-hosted"];
  }
  if (!rehearsal && scheduled["self-hosted"] && "web" in pausedTargets) {
    dropped.push({target:"self-hosted", reason: "requires paused web target"});
    delete scheduled["self-hosted"];
  }
  if (!rehearsal && preparedHash && scheduled["self-hosted"] === preparedHash) {
    throw new Error("Expected the tested native candidate to be published. Retry Release on main.");
  }
  const needsNativePrepare = Boolean(
    !rehearsal && waitForCandidate && scheduled["self-hosted"],
  );
  if (!rehearsal && waitForCandidate) delete scheduled["self-hosted"];
  if (scheduled["self-hosted"]) scheduled.web = currentHashes.web;

  // A store build carries the bundle, so the native job also records the
  // update target. Otherwise the next release run would publish the same bundle.
  // Because app.base.json uses runtimeVersion: { policy: "fingerprint" }, an OTA
  // update built after a native fingerprint change targets a runtime version that
  // installed store builds do not have (and may rely on unshipped native code).
  // Drop mobile-ota-<platform> even in hourly when the store build is deferred.
  const bundledUpdates = {};
  for (const [nativeTarget, otaTarget] of NATIVE_TO_OTA_PAIR) {
    if (rehearsal) continue;
    if (nativeTarget in scheduled) {
      if (otaTarget in scheduled) {
        delete scheduled[otaTarget];
        dropped.push({
          target: otaTarget,
          reason: `superseded by ${nativeTarget}`,
        });
      }
      if (!newerLive.has(otaTarget)) {
        bundledUpdates[otaTarget] = currentHashes[otaTarget];
      }
    } else if (deferredNativeTargets.has(nativeTarget) && otaTarget in scheduled) {
      delete scheduled[otaTarget];
      dropped.push({
        target: otaTarget,
        reason: `superseded by ${nativeTarget} (deferred to daily)`,
      });
    }
  }

  const workflows = {};
  for (const [workflowKey, targetIds] of Object.entries(WORKFLOW_TARGETS)) {
    const targetMap = {};
    for (const targetId of targetIds) {
      if (targetId in scheduled) {
        targetMap[targetId] = scheduled[targetId];
      }
    }
    workflows[workflowKey] = targetMap;
  }
  Object.assign(workflows.mobileNative, bundledUpdates);

  return {
    workflows,
    scheduled,
    dropped,
    deferred,
    needsNativePrepare,
  };
}

export function formatGithubOutputs({ plan, currentHashes }) {
  const workflowOutputNames = [
    ["backend", "backend"],
    ["selfHosted", "self_hosted"],
    ["mobileOta", "mobile_ota"],
    ["mobileNative", "mobile_native"],
    ["extension", "extension"],
    ["obsidian", "obsidian"],
    ["sdk", "sdk"],
    ["agentPlugins", "agent_plugins"],
  ];

  const lines = [`hashes=${JSON.stringify(currentHashes)}`];
  lines.push(
    `backend_target_ids=${Object.keys(plan.workflows.backend).join(",")}`,
  );
  lines.push(
    `needs_native_prepare=${plan.needsNativePrepare ? "true" : "false"}`,
  );

  for (const [workflowKey, outputPrefix] of workflowOutputNames) {
    const targetMap = plan.workflows[workflowKey];
    const hasTargets = Object.keys(targetMap).length > 0;
    lines.push(`${outputPrefix}_targets=${JSON.stringify(targetMap)}`);
    lines.push(`${outputPrefix}_has_targets=${hasTargets ? "true" : "false"}`);
  }

  return lines;
}

function parseCliArgs(argv) {
  const parsed = {
    hashesFile: null,
    hashesJson: null,
    ledgerFile: null,
    ledgerJson: null,
    cadence: "all",
    phonePauseFile: null,
    keepNewerThan: null,
    githubOutput: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--hashes-file") {
      parsed.hashesFile = argv[++index] ?? null;
    } else if (arg === "--hashes") {
      parsed.hashesJson = argv[++index] ?? null;
    } else if (arg === "--ledger-file") {
      parsed.ledgerFile = argv[++index] ?? null;
    } else if (arg === "--ledger") {
      parsed.ledgerJson = argv[++index] ?? null;
    } else if (arg === "--cadence") {
      parsed.cadence = argv[++index] ?? "all";
    } else if (arg === "--phone-pause-file") {
      parsed.phonePauseFile = argv[++index] ?? null;
    } else if (arg === "--keep-newer-than") {
      parsed.keepNewerThan = argv[++index] ?? null;
    } else if (arg === "--rehearsal") {
      parsed.rehearsal = true;
    } else if (arg === "--github-output") {
      parsed.githubOutput = argv[++index] ?? null;
    } else if (arg === "--help" || arg === "-h") {
      console.error(
        "Usage: node scripts/deploy/release/plan.mjs --hashes-file <path> --ledger-file <path> [--cadence hourly|daily|all] [--phone-pause-file <path>] [--keep-newer-than <sha>] [--rehearsal] [--github-output <path>]",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return parsed;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = parseCliArgs(process.argv.slice(2));
  const hashesRaw = args.hashesFile
    ? await readFile(args.hashesFile, "utf8")
    : args.hashesJson;
  const ledgerRaw = args.ledgerFile
    ? await readFile(args.ledgerFile, "utf8")
    : args.ledgerJson ?? "{}";

  if (!hashesRaw) {
    throw new Error("Provide --hashes-file <path> or --hashes <json>");
  }

  let phonePausedTargets = {};
  if (args.phonePauseFile) {
    const pauseRaw = JSON.parse(await readFile(args.phonePauseFile, "utf8"));
    const pausedMap = pauseRaw?.paused ?? pauseRaw;
    if (pausedMap && typeof pausedMap === "object") {
      for (const [targetId, entry] of Object.entries(pausedMap)) {
        const reason = typeof entry === "string" ? entry : entry?.reason;
        if (typeof reason === "string" && reason.length > 0) {
          phonePausedTargets[targetId] = reason;
        }
      }
    }
  }

  const currentHashes = JSON.parse(hashesRaw);
  const ledger = JSON.parse(ledgerRaw);
  const plan = planRelease({
    currentHashes,
    ledger,
    rehearsal: args.rehearsal === true,
    cadence: args.cadence,
    phonePausedTargets,
    newerLiveTargets: args.keepNewerThan
      ? findNewerLiveTargets({
          ledger,
          sha: args.keepNewerThan,
          isAncestor: createGitIsAncestor(),
        })
      : new Set(),
    preparedHash: process.env.PREPARED_HASH,
    waitForCandidate: process.env.MEMEX_WAIT_FOR_CANDIDATE === "true",
    selfHostedEnabled: process.env.MEMEX_SELF_HOSTED_ENABLED === "true",
  });

  if (args.githubOutput) {
    const lines = formatGithubOutputs({ plan, currentHashes });
    await appendFile(args.githubOutput, `${lines.join("\n")}\n`);
  }

  console.log(JSON.stringify(plan, null, 2));
}
