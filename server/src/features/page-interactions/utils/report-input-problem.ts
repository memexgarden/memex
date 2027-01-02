import type { LoggerServiceInterface } from "@app/common/features/core/services/types";

/**
 * Counts the inputs that a stricter check would refuse, before it refuses any.
 * The entry names the field only, because its value can be private.
 */
export function reportInputProblem(params: {
  logger: LoggerServiceInterface;
  functionName: string;
  problem: string | null;
}): void {
  const { logger, functionName, problem } = params;
  if (problem) logger.warn("Input would be refused", { functionName, problem });
}
