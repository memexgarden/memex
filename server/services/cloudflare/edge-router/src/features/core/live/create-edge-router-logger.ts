import type { EdgeRouterLoggerInterface } from "../../edge-router/types";
import { JsonLoggerService } from "../services/json-logger-service";

export function createEdgeRouterLogger(): EdgeRouterLoggerInterface {
  return new JsonLoggerService();
}
