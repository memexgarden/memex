import type { RuntimeLogger } from "../types";

/**
 * Keeps every field. The shared Core logger drops the ids that connect a
 * message to its run.
 */
export class ConsoleRuntimeLogger implements RuntimeLogger {
  info(message: string, fields: Record<string, unknown>): void {
    // oxlint-disable-next-line no-console -- The one place that writes injected runtime logs.
    console.info(message, fields);
  }

  error(message: string, fields: Record<string, unknown>): void {
    console.error(message, fields);
  }
}
