import { toCommonJson } from "../../core/utils/to-common-json";
import type {
  ContentProcessingRequestRow,
  ContentProcessingRequestUpdate,
} from "../storage/types";
import { isStageOpen, MAX_STAGE_ATTEMPTS } from "./continue-request";

const QUEUE_STAGES = ["enrichment", "indexing", "auto_tagging"] as const;

export type QueueStage = (typeof QUEUE_STAGES)[number];
export type StageFailureMessage = { stage: QueueStage; message: string };

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** An earlier run says nothing about the providers now, so it does not count. */
export function listCompletedStages(
  before: ContentProcessingRequestRow,
  after: ContentProcessingRequestRow,
): QueueStage[] {
  return QUEUE_STAGES.filter(
    (stage) =>
      isStageOpen(before[`${stage}_status`]) &&
      after[`${stage}_status`] === "completed",
  );
}

/** The stages that this run failed. A partly indexed item counts as failed. */
export function listStageFailures(
  before: ContentProcessingRequestRow,
  after: ContentProcessingRequestRow,
): StageFailureMessage[] {
  return QUEUE_STAGES.flatMap((stage) => {
    if (!isStageOpen(before[`${stage}_status`])) return [];
    if (after[`${stage}_status`] === "failed") {
      return [{ stage, message: after[`${stage}_error`] ?? "" }];
    }
    const { outcome, embeddingIssue } = asRecord(
      asRecord(after.result_payload).indexing,
    );
    return stage === "indexing" &&
      after.indexing_status === "completed" &&
      outcome === "incomplete"
      ? [{ stage, message: String(asRecord(embeddingIssue).message ?? "") }]
      : [];
  });
}

/**
 * Lets the failed stages wait in the queue again, or returns null when one of
 * them has no try left. `isCounted` is false for a failure that says nothing
 * about the item. The item then has all its tries again, because a restart of
 * the worker forgets that the provider was down.
 */
export function createReopenPatch(params: {
  after: ContentProcessingRequestRow;
  failures: StageFailureMessage[];
  isCounted: boolean;
}): ContentProcessingRequestUpdate | null {
  const { after, isCounted } = params;
  const failed = new Set(params.failures.map(({ stage }) => stage));
  const stages = new Set(failed);
  // The index must take up the analysis that comes later.
  if (stages.has("enrichment") && after.indexing_status !== "skipped") {
    stages.add("indexing");
  }
  const reopened = QUEUE_STAGES.filter((stage) => stages.has(stage));
  if (
    isCounted &&
    [...failed].some(
      (stage) => after[`${stage}_attempts`] >= MAX_STAGE_ATTEMPTS,
    )
  ) {
    return null;
  }
  const { errorCode: _errorCode, ...result } = asRecord(after.result_payload);
  if (stages.has("indexing")) delete result.indexing;
  return {
    ...Object.fromEntries(
      reopened.flatMap((stage) => [
        [`${stage}_status`, "pending"],
        [`${stage}_error`, null],
        [`${stage}_finished_at`, null],
        // An indexing that only runs again used up no try.
        ...(isCounted && failed.has(stage) ? [] : [[`${stage}_attempts`, 0]]),
      ]),
    ),
    current_stage: reopened[0],
    overall_status: "running",
    last_error_stage: null,
    last_error_message: null,
    result_payload: toCommonJson(result),
  };
}
