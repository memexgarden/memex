/* global process */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { changeEnvFile } from "../../../../server/launcher/env-file.mjs";
import { resolveExternalServices } from "../../../../server/launcher/external-services.mjs";
import { replaceEnvironmentValues } from "./environment-text.mjs";
import { applyRailwayPerformance } from "./railway-operations.mjs";

export async function runPerformanceRequest(
  request,
  options,
  {
    installRoot,
    homeRoot,
    envPath,
    log,
    run,
    runLauncher,
    hasSystemdTarget,
    waitForPublicReadiness,
  },
) {
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    throw new Error("Performance request must be a JSON object");
  }
  if (request.operation !== undefined && request.operation !== "performance") {
    throw new Error(
      `Unexpected operation "${String(request.operation)}" in performance request`,
    );
  }
  const targetInstallRoot = path.resolve(options.installDir ?? installRoot);
  const targetStateRoot = path.resolve(options.stateRoot ?? homeRoot);
  const targetEnvPath = path.resolve(options.envPath ?? envPath);
  const targetMode = options.mode ?? "self-hosted";

  const performanceModulePath = path.join(
    targetInstallRoot,
    "server",
    "launcher",
    "performance.mjs",
  );
  const profilesPath = path.join(
    targetInstallRoot,
    "server",
    "launcher",
    "performance-profiles.json",
  );
  const {
    ALL_SOCKET_SLEEP_SERVICES,
    PROXIED_SOCKET_SLEEP_SERVICES,
    SERVICE_RESTART_ORDER,
    loadPerformanceProfiles,
    sortServicesForRestart,
    validatePerformanceValues,
  } = await import(pathToFileURL(performanceModulePath).href);

  const profiles = await loadPerformanceProfiles(profilesPath);
  const validated = validatePerformanceValues(request.values, profiles);

  const knownServices = new Set([
    ...SERVICE_RESTART_ORDER,
    "auth",
    "storage-gateway",
    "functions-always-on",
    "functions-serverless",
    "server",
    ...profiles.settings.flatMap((setting) =>
      Array.isArray(setting.restartServices) ? setting.restartServices : [],
    ),
  ]);

  let rawRestartServices = [];
  if (Array.isArray(request.restartServices)) {
    for (const serviceName of request.restartServices) {
      if (typeof serviceName !== "string" || !knownServices.has(serviceName)) {
        throw new Error(
          `Unknown service "${String(serviceName)}" in performance request restartServices`,
        );
      }
    }
    rawRestartServices = request.restartServices;
  } else if (Array.isArray(request.changedSettingIds)) {
    const byId = new Map(
      profiles.settings.map((setting) => [setting.id, setting]),
    );
    for (const id of request.changedSettingIds) {
      const setting = byId.get(id);
      if (!setting) {
        throw new Error(
          `Unknown setting "${String(id)}" in performance request changedSettingIds`,
        );
      }
      for (const serviceName of setting.restartServices ?? []) {
        rawRestartServices.push(serviceName);
      }
    }
  }

  const managedDeployment =
    options.managedDeployment ??
    process.env.MEMEX_MANAGED_DEPLOYMENT === "true";
  const externalEnv = options.env ?? process.env;
  const externalSet = managedDeployment
    ? new Set()
    : new Set(
        resolveExternalServices({
          mode: targetMode,
          env: externalEnv,
          pgHost: externalEnv.POSTGRES_HOST ?? "127.0.0.1",
          qdrantUrl: externalEnv.QDRANT_URL ?? "",
        }).externalServices,
      );
  const orderedRestartServices = sortServicesForRestart(
    rawRestartServices.filter((service) => !externalSet.has(service)),
  );

  if (managedDeployment) {
    if (orderedRestartServices.length > 0) {
      log(
        `Applying Railway performance settings to: ${orderedRestartServices.join(", ")}`,
      );
      await applyRailwayPerformance({
        profiles,
        envVars: validated.envVars,
        restartServices: orderedRestartServices,
        log,
      });
    }
    if (options.skipReadinessCheck !== true) {
      await waitForPublicReadiness(
        options.readinessTimeoutMs,
        options.readinessUrl,
      );
    }
    log("Railway performance settings applied");
    return {
      mode: "railway",
      restartedServices: orderedRestartServices,
      updatedEnvKeys: Object.keys(validated.envVars),
    };
  }

  const nextEnvironment = await changeEnvFile(
    { envPath: targetEnvPath, log },
    (source) => replaceEnvironmentValues(source, validated.envVars),
  );

  const readEnvKeyFromText = (source, key) => {
    const match = source.match(new RegExp(`^${key}=(.*)$`, "m"));
    return match ? match[1].trim().replace(/^["']|["']$/g, "") : "";
  };
  const parseNonNegativeInt = (raw) =>
    /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : 0;
  const effectiveIdleSleepMinutes = parseNonNegativeInt(
    readEnvKeyFromText(nextEnvironment, "MEMEX_IDLE_SLEEP_MINUTES"),
  );
  const rawEffectiveRealtimeIdleSleep = readEnvKeyFromText(
    nextEnvironment,
    "MEMEX_REALTIME_IDLE_SLEEP_MINUTES",
  );
  const effectiveRealtimeIdleSleepMinutes = rawEffectiveRealtimeIdleSleep
    ? parseNonNegativeInt(rawEffectiveRealtimeIdleSleep)
    : effectiveIdleSleepMinutes;

  const effectiveIdleSleepForService = (service) => {
    if (!ALL_SOCKET_SLEEP_SERVICES.has(service)) return 0;
    if (service === "realtime") return effectiveRealtimeIdleSleepMinutes;
    return effectiveIdleSleepMinutes;
  };

  const useSystemd = options.useSystemd ?? (await hasSystemdTarget());
  if (orderedRestartServices.length > 0) {
    const childEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !key.startsWith("MEMEX_PERF_") &&
          key !== "MEMEX_IDLE_SLEEP_MINUTES" &&
          key !== "MEMEX_REALTIME_IDLE_SLEEP_MINUTES",
      ),
    );
    Object.assign(childEnv, validated.envVars);

    if (useSystemd) {
      for (const service of orderedRestartServices) {
        if (effectiveIdleSleepForService(service) <= 0) continue;
        if (PROXIED_SOCKET_SLEEP_SERVICES.has(service)) {
          await run("systemctl", [
            "stop",
            `memex-${service}-proxy.service`,
          ]).catch(() => undefined);
        }
        await run("systemctl", ["stop", `memex-${service}.service`]).catch(
          () => undefined,
        );
      }
      log("Reinstalling systemd units for updated performance settings");
      await runLauncher(["systemd", "install"], {
        installDir: targetInstallRoot,
        stateRoot: targetStateRoot,
        envPath: targetEnvPath,
        env: childEnv,
        replaceEnv: true,
      });
      for (const service of orderedRestartServices) {
        if (effectiveIdleSleepForService(service) > 0) {
          if (PROXIED_SOCKET_SLEEP_SERVICES.has(service)) {
            await run("systemctl", [
              "stop",
              `memex-${service}-proxy.service`,
            ]).catch(() => undefined);
          }
          await run("systemctl", ["stop", `memex-${service}.service`]).catch(
            () => undefined,
          );
          log(`Restarting systemd socket memex-${service}.socket`);
          await run("systemctl", ["restart", `memex-${service}.socket`]);
        } else {
          log(`Restarting systemd service memex-${service}.service`);
          await run("systemctl", ["restart", `memex-${service}.service`]);
        }
      }
      // Stopping any unit required by memex.target (or disabling obsolete
      // sockets during unit install) deactivates memex.target and PartOf units
      // such as memex-pgbackrest.timer. Start both again once units are up.
      log("Starting memex.target and memex-pgbackrest.timer");
      await run("systemctl", [
        "start",
        "memex.target",
        "memex-pgbackrest.timer",
      ]);
    } else {
      const stopOrder = orderedRestartServices.toReversed();
      log(
        `Stopping native launcher services for performance update: ${stopOrder.join(", ")}`,
      );
      await runLauncher(["stop", ...stopOrder], {
        installDir: targetInstallRoot,
        mode: targetMode,
        stateRoot: targetStateRoot,
        envPath: targetEnvPath,
        portOffset: options.portOffset,
        env: childEnv,
        replaceEnv: true,
      });
      log(
        `Starting native launcher services for performance update: ${orderedRestartServices.join(", ")}`,
      );
      await runLauncher(["start", ...orderedRestartServices, "--no-deps"], {
        installDir: targetInstallRoot,
        mode: targetMode,
        stateRoot: targetStateRoot,
        envPath: targetEnvPath,
        portOffset: options.portOffset,
        env: childEnv,
        replaceEnv: true,
      });
    }
  }

  if (options.skipReadinessCheck !== true) {
    await waitForPublicReadiness(
      options.readinessTimeoutMs,
      options.readinessUrl,
    );
  }
  log(
    `Performance settings applied (restarted: ${orderedRestartServices.length > 0 ? orderedRestartServices.join(", ") : "none"})`,
  );
  return {
    mode: useSystemd ? "systemd" : "launcher",
    restartedServices: orderedRestartServices,
    updatedEnvKeys: Object.keys(validated.envVars),
  };
}
