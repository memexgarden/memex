import type { LoggerServiceInterface } from "@app/common/features/core/services/types";
import { BackendConsoleLoggerService } from "../services/backend-console-logger-service";

export const backendLogger: LoggerServiceInterface =
  new BackendConsoleLoggerService();
