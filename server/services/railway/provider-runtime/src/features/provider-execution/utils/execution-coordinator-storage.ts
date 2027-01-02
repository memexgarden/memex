import type { AiRuntimeStorageInterface } from "../../provider-state/types";
import type {
  admitConversationRestart,
  admitExecution,
} from "./execution-admission";
import type { ExecutionAttemptDeps } from "./execution-attempt";

export type ExecutionCoordinatorStorage = ExecutionAttemptDeps["storage"] &
  Parameters<typeof admitExecution>[0]["storage"] &
  Parameters<typeof admitConversationRestart>[0]["storage"] &
  Pick<
    AiRuntimeStorageInterface,
    | "decideApproval"
    | "getAuthorizedConnectionOwners"
    | "listCancelledExecutions"
    | "getConnection"
    | "getExecution"
    | "getExecutionIfExists"
    | "persistChatExecution"
    | "updateExecution"
  >;
