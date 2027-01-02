import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Effect } from "effect";
import {
  MEMEX_PERFORMANCE_SETTINGS_VERSION,
  buildPerformanceUpdateSchema,
  memexPerformanceCatalogueSchema,
  type MemexPerformanceCatalogue,
  type MemexPerformanceSettingValue,
  type MemexPerformanceSettingsDocument,
  type MemexPerformanceStatusResponse,
} from "@app/common/features/self-hosting/utils/performance";
import performanceProfilesJson from "../../../../launcher/performance-profiles.json" with { type: "json" };
import type { SelfHostedServerConfig } from "./config";
import { RequestBodyError } from "./http";
import type { PerformanceSettingsStorage } from "../storage/performance-settings-storage";

const performanceCatalogue: MemexPerformanceCatalogue =
  memexPerformanceCatalogueSchema.parse(performanceProfilesJson);

const performanceUpdateSchema =
  buildPerformanceUpdateSchema(performanceCatalogue);

function computeChangedSettingIds(params: {
  catalogue: MemexPerformanceCatalogue;
  current: MemexPerformanceSettingsDocument | null;
  nextValues: Record<string, MemexPerformanceSettingValue>;
}): string[] {
  if (!params.current) {
    return params.catalogue.settings.map((setting) => setting.id);
  }
  return params.catalogue.settings
    .filter(
      (setting) =>
        params.current?.values[setting.id] !== params.nextValues[setting.id],
    )
    .map((setting) => setting.id);
}

function computeRestartServices(params: {
  catalogue: MemexPerformanceCatalogue;
  changedSettingIds: string[];
  externalServices: Set<string>;
}): string[] {
  const changedSet = new Set(params.changedSettingIds);
  const services: string[] = [];
  const seen = new Set<string>();
  for (const setting of params.catalogue.settings) {
    if (!changedSet.has(setting.id)) continue;
    for (const service of setting.restartServices) {
      if (params.externalServices.has(service)) continue;
      if (!seen.has(service)) {
        seen.add(service);
        services.push(service);
      }
    }
  }
  return services;
}

function areAllChangesExternal(params: {
  catalogue: MemexPerformanceCatalogue;
  changedSettingIds: string[];
  externalServices: Set<string>;
}): boolean {
  if (
    params.changedSettingIds.length === 0 ||
    params.externalServices.size === 0
  ) {
    return false;
  }
  const byId = new Map(
    params.catalogue.settings.map((setting) => [setting.id, setting]),
  );
  return params.changedSettingIds.every((id) => {
    const setting = byId.get(id);
    return (
      setting !== undefined &&
      setting.restartServices.length > 0 &&
      setting.restartServices.every((service) =>
        params.externalServices.has(service),
      )
    );
  });
}

export function createPerformanceRuntime(params: {
  config: SelfHostedServerConfig;
  storage: PerformanceSettingsStorage;
}) {
  const externalServicesList = params.config.externalServices ?? [];
  const externalServices = new Set(externalServicesList);
  const catalogue = {
    ...performanceCatalogue,
    presetsOnly: params.config.performancePresetsOnly,
    ...(externalServicesList.length > 0
      ? { externalServices: externalServicesList }
      : {}),
  };
  const getStatus = (): Effect.Effect<
    MemexPerformanceStatusResponse,
    unknown
  > =>
    Effect.gen(function* () {
      yield* params.storage.enqueueWrite(
        params.storage.finishInterruptedChange(),
      );
      const [current, pending, lastResult] = yield* Effect.all(
        [
          params.storage.readCurrentSettings(),
          params.storage.readPendingRequest(),
          params.storage.readLastResult(),
        ],
        { concurrency: "unbounded" },
      );
      return {
        catalogue,
        current,
        pending,
        lastResult,
      };
    });

  return {
    getStatus,
    apply(
      adminEmail: string,
      input: unknown,
    ): Effect.Effect<MemexPerformanceStatusResponse, unknown> {
      return Effect.gen(function* () {
        const parsed = yield* Effect.try({
          try: () => performanceUpdateSchema.parse(input),
          catch: (error) => error,
        });
        if (catalogue.presetsOnly && parsed.preset === "custom") {
          return yield* Effect.fail(
            new RequestBodyError(
              "This server only supports built-in performance presets.",
              400,
            ),
          );
        }
        const nextValues = parsed.values as Record<
          string,
          MemexPerformanceSettingValue
        >;

        yield* params.storage.enqueueWrite(
          Effect.gen(function* () {
            const finished = yield* params.storage.finishInterruptedChange();
            if (
              finished &&
              finished.settings.preset === parsed.preset &&
              isDeepStrictEqual(finished.settings.values, nextValues)
            ) {
              return;
            }
            const pendingFiles = yield* params.storage.findPendingFilenames();
            if (pendingFiles.length > 0) {
              return yield* Effect.fail(
                new RequestBodyError(
                  "A performance settings change is already pending",
                  409,
                ),
              );
            }

            const current = yield* params.storage.readCurrentSettings();
            const changedSettingIds = computeChangedSettingIds({
              catalogue,
              current,
              nextValues,
            });
            if (
              areAllChangesExternal({
                catalogue,
                changedSettingIds,
                externalServices,
              })
            ) {
              return yield* Effect.fail(
                new RequestBodyError(
                  "Postgres and Qdrant performance settings live in .env and apply on the next docker compose up -d.",
                  400,
                ),
              );
            }
            const restartServices = computeRestartServices({
              catalogue,
              changedSettingIds,
              externalServices,
            });

            const nowIso = new Date().toISOString();
            const requestId = randomUUID();
            const settings: MemexPerformanceSettingsDocument = {
              version: MEMEX_PERFORMANCE_SETTINGS_VERSION,
              preset: parsed.preset,
              values: nextValues,
              updatedAt: nowIso,
              updatedBy: adminEmail,
            };

            yield* params.storage.writeSettingsAndOperation({
              settings,
              operation: {
                requestId,
                operation: "performance",
                instanceId: params.config.discovery.instanceId,
                requestedAt: nowIso,
                values: nextValues,
                changedSettingIds,
                restartServices,
              },
            });
          }),
        );

        return yield* getStatus();
      });
    },
  };
}

export type PerformanceRuntime = ReturnType<typeof createPerformanceRuntime>;
