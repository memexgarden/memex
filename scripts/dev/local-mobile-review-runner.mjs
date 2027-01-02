/* oxlint-disable no-console -- Local review progress and results go to the terminal. */
// Device detection, cached Release app builds, and native E2E
// execution for scripts/dev/local-mobile-review.mjs.

import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import {
  appBinaryName,
  CACHE_REL_DIR,
  computeBuildKey,
  selectAndroidAvd,
} from "./local-mobile-review-plan.mjs";
import {
  leaseAndroidPort,
  leaseIosSimulator,
  leasedByReview,
  shutDownSimulator,
} from "./mobile-device-lease.mjs";
import { cacheBuild, restoreBuild } from "./mobile-build-cache.mjs";
import { runCommand } from "./mobile-review-process.mjs";
import { reviewSelection, reviewResults } from "./mobile-review-results.mjs";
import { sharedInputs, matchesBuild } from "./mobile-build-inputs.mjs";
import { reviewAvd, ensureQuickBoot } from "./mobile-quick-boot.mjs";

const ADB_CALL_MS = 5_000;
const ANDROID_READY_MS = 240_000;

function log(line) {
  console.log(`[local-mobile-review] ${line}`);
}

export const preferredIosUdid =
  process.env.MEMEX_MOBILE_REVIEW_IOS_DEVICE_ID?.trim() ||
  process.env.E2E_MOBILE_DEVICE_ID?.trim() ||
  undefined;

export function listSimulators() {
  try {
    return JSON.parse(
      execFileSync("xcrun", ["simctl", "list", "devices", "-j"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  } catch {
    // Without Xcode there are none, and the prerequisites say what to install.
    return {};
  }
}

function androidSdkDir() {
  return (
    process.env.ANDROID_HOME ||
    process.env.ANDROID_SDK_ROOT ||
    path.join(process.env.HOME ?? "", "Library/Android/sdk")
  );
}

function runningEmulators() {
  return execFileSync("adb", ["devices"], {
    encoding: "utf8",
    timeout: ADB_CALL_MS,
    stdio: ["ignore", "pipe", "pipe"],
  })
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/)[0])
    .filter((serial) => serial.startsWith("emulator-"));
}

function avdOf(serial) {
  try {
    return adb(serial, "emu", "avd", "name").split(/\r?\n/)[0].trim();
  } catch {
    return null; // It is starting or stopping.
  }
}

/** The AVD that a review can boot, or null on a machine without Android. */
export function detectAndroidAvd() {
  const emulatorBin = path.join(androidSdkDir(), "emulator/emulator");
  if (!existsSync(emulatorBin)) return null;
  let running;
  try {
    running = runningEmulators();
  } catch {
    return null;
  }
  const preferredAvd =
    process.env.MEMEX_MOBILE_REVIEW_ANDROID_AVD?.trim() ||
    process.env.E2E_FULL_ANDROID_AVD?.trim();
  if (!preferredAvd && !process.env.ANDROID_AVD_HOME) {
    const managed = reviewAvd({ sdk: androidSdkDir() });
    if (managed) return managed;
  }
  const avds = execFileSync(emulatorBin, ["-list-avds"], {
    encoding: "utf8",
    timeout: ADB_CALL_MS,
    stdio: ["ignore", "pipe", "pipe"],
  })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return selectAndroidAvd({
    avds,
    lockedAvds: running
      .filter((serial) => !leasedByReview(serial))
      .map(avdOf)
      .filter(Boolean),
    preferredAvd,
  });
}

function stopEmulator(serial) {
  try {
    adb(serial, "emu", "kill");
  } catch {
    // It already stopped.
  }
}

/**
 * Leases a device that no other review, T3 Code or person uses. `release`
 * shuts it down, so no simulator or emulator stays behind.
 */
async function leaseDevice(platform, runtime = undefined) {
  const leased =
    platform === "ios"
      ? await leaseIosSimulator({
          simctlJson: listSimulators(),
          runtime,
          preferredUdid: preferredIosUdid,
        })
      : await leaseAndroidPort({
          runningSerials: runningEmulators(),
          stopEmulator,
        });
  if (!leased && runtime) return null;
  if (!leased) {
    throw new Error(
      platform === "ios" && preferredIosUdid
        ? `Simulator ${preferredIosUdid} is in use. Unset the device ID to use a free one.`
        : `No free ${platform} device: every one is booted or leased by another review.`,
    );
  }
  const id = platform === "ios" ? leased.udid : leased.serial;
  // A simulator that a person named and booted stays as it was.
  const keep =
    platform === "ios" && preferredIosUdid && leased.state === "Booted";
  return {
    id,
    port: leased.port,
    runtime: leased.runtime,
    async release() {
      try {
        if (platform === "android") stopEmulator(id);
        else if (!keep) shutDownSimulator(id);
      } finally {
        await leased.release();
      }
    },
  };
}

export async function ensureAppBuild(input) {
  const { repoRoot, cacheDir, namespace, platform } = input;
  const outputDir = path.join(cacheDir, "app", platform);
  const appPath = path.join(outputDir, appBinaryName(platform));
  mkdirSync(outputDir, { recursive: true });
  let shared;
  let action = "full";
  let buildKey = computeBuildKey(input);
  try {
    shared = sharedInputs(input);
    if (shared) {
      buildKey = computeBuildKey({ ...input, ...shared });
      action = restoreBuild({ ...shared, buildKey, appPath });
    }
  } catch {
    log("Shared app cache unavailable. Building locally.");
    shared = null;
  }
  if (action === "reuse") {
    log(`Reusing shared ${platform} app (${buildKey}).`);
    return { buildKey, appPath };
  }
  const args = [
    "testing/e2e/mobile/scripts/build-app.mjs",
    namespace,
    platform,
    "--output-dir",
    outputDir,
  ];
  if (action === "swap") {
    log(`Replacing the ${platform} bundle in a shared app.`);
    const status = await runCommand(repoRoot, process.execPath, [
      ...args,
      "--swap-bundle",
    ]);
    input.interrupted.throwIfAborted();
    if (status !== 0 || !existsSync(appPath)) {
      log("Could not verify the new bundle. Running a full build.");
      action = "full";
    }
  }
  if (action === "full") {
    // Pre-existing generated projects may have been configured for a store build.
    if (existsSync(path.join(repoRoot, "client/touchpoints/mobile", platform)))
      shared = null;
    rmSync(appPath, { recursive: true, force: true });
    log(`Building the ${platform} test app.`);
    const status = await runCommand(repoRoot, process.execPath, args);
    input.interrupted.throwIfAborted();
    if (status !== 0 || !existsSync(appPath)) {
      throw new Error(
        `Failed to build the ${platform} test app (exit ${status}).`,
      );
    }
  }
  if (shared) {
    try {
      if (matchesBuild(input, shared.nativeKey, appPath))
        cacheBuild({ ...shared, buildKey, appPath });
    } catch {
      log("Could not save this app in the shared cache.");
    }
  }
  return { buildKey, appPath };
}

function adb(serial, ...args) {
  return execFileSync("adb", ["-s", serial, ...args], {
    encoding: "utf8",
    timeout: ADB_CALL_MS,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function androidNotReady(serial) {
  try {
    if (adb(serial, "shell", "getprop", "sys.boot_completed") !== "1") {
      return "sys.boot_completed is not 1";
    }
    if (adb(serial, "shell", "echo", "ready") !== "ready") {
      return "adb shell echo did not answer";
    }
    if (!adb(serial, "shell", "pm", "path", "android").startsWith("package:")) {
      return "package manager does not answer";
    }
    return null;
  } catch (error) {
    return error.code === "ETIMEDOUT"
      ? `adb timed out after ${ADB_CALL_MS} ms`
      : String(error.stderr || error.message)
          .trim()
          .split("\n")[0];
  }
}

async function stopProcess(proc) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exit = once(proc, "exit");
  proc.kill("SIGTERM");
  const force = setTimeout(() => proc.kill("SIGKILL"), 10_000);
  await exit;
  clearTimeout(force);
}

async function bootAndroidAvd(input) {
  const { avd, serial, interrupted, appPath } = input;
  if (avd.root) {
    await ensureQuickBoot(
      avd,
      async () => {
        interrupted.throwIfAborted();
        log("Preparing a clean Android Quick Boot snapshot.");
        const proc = await startEmulator(input, true);
        try {
          // Emulator 36.6 can abort if it saves while shutting down.
          const saved = execFileSync(
            "adb",
            ["-s", serial, "emu", "avd", "snapshot", "save", "default_boot"],
            { encoding: "utf8", timeout: 60_000 },
          );
          if (saved.trim() !== "OK")
            throw new Error(
              `Could not save Android Quick Boot snapshot: ${saved}`,
            );
          const exited = once(proc, "exit", {
            signal: AbortSignal.timeout(60_000),
          });
          adb(serial, "emu", "kill");
          const [code] = await exited;
          interrupted.throwIfAborted();
          if (code !== 0)
            throw new Error("Android snapshot preparation failed.");
        } finally {
          await stopProcess(proc);
        }
      },
      interrupted,
    );
  }
  interrupted.throwIfAborted();
  await startEmulator(input, false);
  prepareChrome(serial);
  // The engine uninstalls before the first reinstall, even on a new AVD.
  if (
    !adb(serial, "shell", "pm", "list", "packages", "garden.memex.mobile")
      .split(/\r?\n/)
      .includes("package:garden.memex.mobile")
  ) {
    execFileSync("adb", ["-s", serial, "install", "-r", appPath], {
      timeout: 60_000,
    });
  }
}

async function startEmulator(
  { avd: device, serial, port, interrupted },
  prepare,
) {
  const avd = device.name ?? device;
  const emulatorBin = path.join(androidSdkDir(), "emulator/emulator");
  log(`Booting Android AVD ${avd} on ${serial}...`);
  const { emulatorArgs } =
    await import("../../testing/e2e/mobile/scripts/emulator-args.mjs");
  const args = emulatorArgs({ avd, port, shared: !prepare });
  if (prepare) args.push("-no-snapshot-load");
  const proc = spawn(emulatorBin, args, {
    env: device.root
      ? { ...process.env, ANDROID_AVD_HOME: device.root }
      : process.env,
    stdio: "ignore",
  });
  let spawnError;
  proc.on("error", (error) => {
    spawnError = error;
  });
  try {
    await waitUntilReady({ avd, serial, proc, interrupted });
  } catch (error) {
    // adb does not list an emulator that is still starting, so `emu kill`
    // cannot stop it.
    if (!spawnError) await stopProcess(proc);
    throw spawnError ?? error;
  }
  return proc;
}

async function waitUntilReady({ avd, serial, proc, interrupted }) {
  const started = Date.now();
  let problem = androidNotReady(serial);
  while (problem) {
    interrupted.throwIfAborted();
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new Error(`Android emulator ${avd} exited before becoming ready.`);
    }
    if (Date.now() - started > ANDROID_READY_MS) {
      throw new Error(
        `Android emulator ${serial} was not ready after ${ANDROID_READY_MS / 1000} s: ${problem}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    problem = androidNotReady(serial);
  }
}

// Share-from-browser scenarios then skip the first-run prompts.
function prepareChrome(serial) {
  adb(
    serial,
    "shell",
    'echo "_ --disable-fre --no-default-browser-check --no-first-run" > /data/local/tmp/chrome-command-line',
  );
  adb(
    serial,
    "shell",
    "pm",
    "grant",
    "com.android.chrome",
    "android.permission.POST_NOTIFICATIONS",
  );
  adb(serial, "shell", "am", "force-stop", "com.android.chrome");
}

function stopAgentDeviceDaemon(repoRoot, agentDeviceBin, deviceId) {
  const stateDir = path.join(repoRoot, CACHE_REL_DIR, "agent-device", deviceId);
  if (!existsSync(stateDir)) return;
  try {
    execFileSync(agentDeviceBin, ["daemon", "stop", "--state-dir", stateDir], {
      stdio: "ignore",
      timeout: 15_000,
    });
  } catch {
    // Daemon may already be stopped.
  }
}

const config = ["--config", "e2e.memex-mobile.config.ts"];

async function runShard({ input, device, index, total, env, selection }) {
  const { repoRoot, platform, e2eBin, interrupted, scenarios } = input;
  interrupted.throwIfAborted();
  const suffix = total > 1 ? `-${index + 1}of${total}` : "";
  const artifacts = path.join(repoRoot, "testing/e2e/.artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(
    path.join(artifacts, `local-mobile-review-${platform}${suffix}-`),
  );
  const output = path.relative(repoRoot, directory);
  const { pending, repeats } = selection;
  const args =
    repeats === 1
      ? [...scenarios]
      : [
          "--repeat-each",
          String(repeats),
          ...pending.map(({ file, source }) => `${file}:${source.line}`),
        ];
  if (total > 1) args.push("--shard", `${index + 1}/${total}`);
  log(
    `Running ${platform}${suffix} (${device.id}): ${args.join(" ") || "full mobile suite"}.`,
  );
  const code = await runCommand(
    repoRoot,
    e2eBin,
    ["run", ...config, "--output", output, ...args],
    { env: { ...env, E2E_MOBILE_DEVICE_ID: device.id } },
  );
  if (code) log(`Failure evidence: ${output}.`);
  interrupted.throwIfAborted();
  const { run } = JSON.parse(
    readFileSync(path.join(directory, "report.json"), "utf8"),
  );
  return { code, run, output };
}

async function settle(tasks) {
  const results = await Promise.allSettled(tasks);
  const error = results.find((r) => r.status === "rejected");
  if (error) throw error.reason;
  return results.map((r) => r.value);
}

export async function runMobileE2e(input) {
  const {
    repoRoot,
    e2eBin,
    agentDeviceBin,
    namespace,
    platform,
    appPath,
    scenarios,
    androidAvd,
    interrupted,
    previous,
    buildKey,
    iosShards,
  } = input;
  const env = {
    ...process.env,
    E2E_NAMESPACE: namespace,
    E2E_MOBILE_PLATFORM: platform,
    E2E_MOBILE_PROVIDER: "testing/e2e/mobile/local-device-provider.ts",
    E2E_MOBILE_APP_ID:
      platform === "android" ? "garden.memex.mobile" : "garden.memex.go.main",
    E2E_MOBILE_APP_PATH: appPath,
    E2E_MOBILE_AGENT_DEVICE_STATE_ROOT: path.join(
      CACHE_REL_DIR,
      "agent-device",
    ),
  };
  const { pairs } = JSON.parse(
    execFileSync(
      e2eBin,
      ["list", ...config, "--reporter", "json", ...scenarios],
      { cwd: repoRoot, env, encoding: "utf8" },
    ),
  );
  const selection = reviewSelection({ pairs, platform, previous, buildKey });
  if (selection.firstFailure)
    log(
      `Repeating ${selection.pending.length} failed ${platform} test(s) three times. First failure: ${selection.firstFailure}.`,
    );
  const device = await leaseDevice(platform);
  const devices = [device];
  try {
    interrupted.throwIfAborted();
    if (platform === "android") {
      await bootAndroidAvd({
        avd: androidAvd,
        appPath,
        serial: device.id,
        port: device.port,
        interrupted,
      });
    } else if (
      iosShards > 1 &&
      !preferredIosUdid &&
      selection.repeats === 1 &&
      pairs.length > 1
    ) {
      const second = await leaseDevice(platform, device.runtime);
      if (second) devices.push(second);
      else
        log("No second simulator on this runtime. Running iOS on one device.");
    }
    return await runShards({ input, devices, env, selection });
  } finally {
    await settle(
      devices.map(async (leased) => {
        stopAgentDeviceDaemon(repoRoot, agentDeviceBin, leased.id);
        await leased.release();
      }),
    );
  }
}

export async function runShards({ input, devices, env, selection }) {
  const { repoRoot, platform, buildKey } = input;
  const shards = await settle(
    devices.map((leased, index) =>
      runShard({
        input,
        device: leased,
        index,
        total: devices.length,
        env,
        selection,
      }),
    ),
  );
  const result = reviewResults({ selection, platform, buildKey, shards });
  for (const shard of shards) {
    if (shard.code !== 0) continue;
    rmSync(path.join(repoRoot, shard.output), { recursive: true });
    log(`Removed reports for passing tests in ${shard.output}.`);
  }
  return result;
}
