import type { EdgeRouterLoggerInterface } from "../../edge-router/types";

/** One JSON line for each event, because log consumers select by its name. */
export class JsonLoggerService implements EdgeRouterLoggerInterface {
  error(event: string, fields: Record<string, unknown>): void {
    console.error(JSON.stringify({ event, ...fields }));
  }
}
