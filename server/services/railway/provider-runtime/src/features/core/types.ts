import type { ProviderModelCatalogStorage } from "../provider-models/storage/provider-model-catalog-storage";
import type { AiRuntimeStorage } from "../provider-state/storage/ai-runtime-storage";
import type {
  AiExecutionEventPayload,
  AiExecutionStatus,
} from "@app/common/features/ai-runtime/services/types";

export type {
  AiExecution,
  AiExecutionApprovalDecision,
  AiExecutionEvent,
  AiExecutionEventPayload,
  AiExecutionRequest,
  AiExecutionResult,
  AiExecutionSessionBinding,
  AiExecutionStartRequest,
  AiExecutionStateChanges,
  AiExecutionStatus,
} from "@app/common/features/ai-runtime/services/types";
export type {
  AiRuntimeCapabilitySnapshot,
  AiRuntimeCitation,
  AiRuntimeConnection,
  AiRuntimeJsonObject,
  AiRuntimeJsonValue,
  AiRuntimeSourcePacket,
} from "@app/common/features/ai-runtime/types";
export type { AiRuntimeCitationCanonicalizationResult } from "@app/common/features/core/utils/ai/ai-runtime-citations";
export type { AiRuntimeProvider } from "@app/common/features/ai-runtime/types";

/** The messages and fields of a log line are its format, so nothing is dropped. */
export interface RuntimeLogger {
  info(message: string, fields: Record<string, unknown>): void;
  error(message: string, fields: Record<string, unknown>): void;
}

interface ProviderRuntimeStorage {
  aiRuntime: AiRuntimeStorage;
  providerModelCatalog: ProviderModelCatalogStorage;
}

export interface ProviderRuntimeLogicProps<
  StorageKeys extends keyof ProviderRuntimeStorage,
> {
  storage: Pick<ProviderRuntimeStorage, StorageKeys>;
}

export interface NormalizedProviderFrame {
  events: AiExecutionEventPayload[];
  nativeSessionId?: string;
  nativeThreadId?: string;
  nativeExecutionId?: string;
  terminalStatus?: Extract<
    AiExecutionStatus,
    "completed" | "failed" | "cancelled" | "interrupted"
  >;
}
