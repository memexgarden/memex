import { Effect } from "effect";
import { onTestFinished, vi } from "vitest";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import type { ContentProcessingRequestRow } from "../storage/types";
import type { ContentProcessingStage } from "../types";
import {
  ContentProcessingQueueLogic,
  type ContentProcessingQueueDeps,
} from "./content-processing-queue-logic";

type Row = ContentProcessingRequestRow;
type Work = (row: Row, stage: ContentProcessingStage) => Promise<void>;

const STAGES = ["enrichment", "indexing", "auto_tagging"] as const;

let created = 0;
export function save(id: string, patch: Partial<Row> = {}): Row {
  created += 1;
  return {
    id,
    user_id: "user",
    content_entity_id: `page-${id}`,
    content_type: "web",
    parent_request_id: null,
    created_at: new Date(created).toISOString(),
    updated_at: "0",
    overall_status: "running",
    fetch_status: "completed",
    enrichment_status: "pending",
    enrichment_attempts: 0,
    indexing_status: "pending",
    indexing_attempts: 0,
    auto_tagging_status: "skipped",
    auto_tagging_attempts: 0,
    result_payload: {},
    ...patch,
  } as Row;
}
export const imported = (
  id: string,
  importId: string,
  patch: Partial<Row> = {},
) => save(id, { parent_request_id: importId, ...patch });

/** The queue on rows in memory. */
export function setUpQueue(
  rows: Row[],
  options: {
    concurrency?: number;
    busy?: Set<string>;
    paused?: Set<string>;
    /** How long the database takes to look for an item. */
    lookupMs?: number;
    work?: Work;
  } = {},
) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const started: string[] = [];
  const alerts: string[] = [];
  const awake: boolean[] = [];
  let running = 0;
  let mostRunning = 0;
  const events = new Map<
    string,
    Parameters<ContentProcessingQueueDeps["openItem"]>[1]
  >();
  const change = (row: Row, patch: Partial<Row>) =>
    Object.assign(row, patch, { updated_at: String(+row.updated_at + 1) });
  const deps = {
    concurrency: options.concurrency ?? 1,
    excludedSources: [],
    isTransportFailure: () => false,
    setPendingWork: (value: boolean) => awake.push(value),
    storage: {
      contentProcessing: {
        findWaitingRequest: (
          query: Parameters<
            ContentProcessingQueueDeps["storage"]["contentProcessing"]["findWaitingRequest"]
          >[0],
        ) =>
          Effect.sync(() => {
            const { lane } = query;
            return (
              [...byId.values()]
                .filter(
                  (row) =>
                    row.overall_status === "running" &&
                    STAGES.some((stage) =>
                      ["pending", "running"].includes(row[`${stage}_status`]),
                    ) &&
                    !query.excludedRequestIds.includes(row.id) &&
                    !query.excludedContentEntityIds.includes(
                      row.content_entity_id!,
                    ) &&
                    !query.excludedUserIds.includes(row.user_id!) &&
                    (lane.kind === "saves"
                      ? row.parent_request_id === null
                      : row.parent_request_id !== null &&
                        row.parent_request_id > (lane.afterImportId ?? "")),
                )
                .sort(
                  (a, b) =>
                    (a.parent_request_id ?? "").localeCompare(
                      b.parent_request_id ?? "",
                    ) || a.created_at.localeCompare(b.created_at),
                )[0] ?? null
            );
          }).pipe(
            Effect.tap(() =>
              options.lookupMs ? Effect.sleep(options.lookupMs) : Effect.void,
            ),
          ),
        loadImportSize: (id: string) =>
          Effect.sync(() => ({ isHeld: options.paused?.has(id) ?? false })),
        findActiveRequestForContentEntity: (query: {
          contentEntityId: string;
          excludeRequestId?: string;
          onlyOpenEnrichment?: boolean;
        }) =>
          Effect.sync(
            () =>
              [...byId.values()].find(
                (row) =>
                  row.id !== query.excludeRequestId &&
                  row.content_entity_id === query.contentEntityId &&
                  row.overall_status === "running" &&
                  [
                    row.enrichment_status,
                    query.onlyOpenEnrichment ? null : row.indexing_status,
                  ].some((status) =>
                    ["pending", "running"].includes(status ?? ""),
                  ),
              ) ?? null,
          ),
        loadRequest: async (id: string) => ({ ...byId.get(id)! }),
        updateRequestIfUnchanged: async (input: {
          requestId: string;
          updatedAt: string;
          patch: Partial<Row>;
        }) => {
          const row = byId.get(input.requestId)!;
          if (row.updated_at !== input.updatedAt) return false;
          change(row, input.patch);
          return true;
        },
      },
    },
    services: {
      logger: { error: vi.fn(), warn: vi.fn() },
      backendSentry: {
        captureException: (error: Error, { context }: { context: string }) => {
          if (!context.endsWith(":stage")) alerts.push(error.message);
        },
      },
      workOwnership: {
        runIfFree: (key: string, work: Effect.Effect<unknown>) =>
          options.busy?.has(key.replace("content-processing:", ""))
            ? Effect.succeed({ acquired: false })
            : Effect.map(work, (result) => ({ acquired: true, result })),
      },
    },
    openItem: (
      row: Row,
      itemEvents: Parameters<ContentProcessingQueueDeps["openItem"]>[1],
    ) => {
      events.set(row.id, itemEvents);
      return {
        clearFailure: () => Effect.void,
        failStage: (failed: Row, stage: ContentProcessingStage, error: Error) =>
          Effect.sync(() => {
            change(byId.get(failed.id)!, {
              [`${stage}_status`]: "failed",
              [`${stage}_error`]: error.message,
              overall_status: stage === "auto_tagging" ? "running" : "failed",
            });
          }),
        resumeStage: (current: Row, stage: ContentProcessingStage) =>
          Effect.tryPromise({
            try: async () => {
              const stored = byId.get(current.id)!;
              started.push(`${current.id}:${stage}`);
              change(stored, {
                [`${stage}_attempts`]: stored[`${stage}_attempts`] + 1,
              });
              running += 1;
              mostRunning = Math.max(mostRunning, running);
              try {
                await options.work?.(stored, stage);
              } finally {
                running -= 1;
              }
              change(stored, { [`${stage}_status`]: "completed" });
              if (
                !STAGES.some((name) => stored[`${name}_status`] === "pending")
              ) {
                stored.overall_status = "completed";
              }
            },
            catch: (error) => error,
          }),
      };
    },
  } as unknown as ContentProcessingQueueDeps;
  const logic = new ContentProcessingQueueLogic(deps);
  const stop = new AbortController();
  const queue = runBoundaryEffect(logic.processWaiting(), {
    signal: stop.signal,
  }).catch(() => undefined);
  onTestFinished(async () => {
    stop.abort();
    await queue;
  });
  return {
    logic,
    started,
    alerts,
    awake,
    row: (id: string) => byId.get(id)!,
    add: (row: Row) => byId.set(row.id, row),
    events,
    readMostRunning: () => mostRunning,
    pass: (ms: number) => vi.advanceTimersByTimeAsync(ms),
  };
}
