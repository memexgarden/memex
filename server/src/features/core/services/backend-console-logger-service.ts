import {
  diagnosticText,
  logFields,
} from "@app/common/features/core/errors/diagnostics";
import type {
  LogFields,
  LoggerServiceInterface,
  LogLevel,
} from "@app/common/features/core/services/types";

const HOSTNAME = /^(?:[\w.-]{1,253}|\[[\da-f:.]{2,45}\])$/;
const ERROR_CODES = /^\w{1,64}(?: \w{1,64})?$/;

/**
 * Lines on the console of the server. Only fields that cannot hold private data
 * are printed: those of `logFields`, and for a page that a provider could not
 * read its hostname and the error codes of the provider.
 */
export class BackendConsoleLoggerService implements LoggerServiceInterface {
  debug(message: string, fields?: LogFields): void {
    this.write("debug", message, fields);
  }

  info(message: string, fields?: LogFields): void {
    this.write("info", message, fields);
  }

  warn(message: string, fields?: LogFields): void {
    this.write("warn", message, fields);
  }

  error(message: string, fields?: LogFields): void {
    this.write("error", message, fields);
  }

  private write(level: LogLevel, message: string, fields?: LogFields): void {
    const { pageDomain, providerError } = fields ?? {};
    const isPageFailure =
      typeof pageDomain === "string" &&
      HOSTNAME.test(pageDomain) &&
      typeof providerError === "string" &&
      ERROR_CODES.test(providerError);
    console[level](
      level.toUpperCase(),
      diagnosticText(message),
      // Node prints a longer object on several lines, and a log host stores
      // each line as its own entry.
      isPageFailure
        ? JSON.stringify({ ...logFields(fields), pageDomain, providerError })
        : logFields(fields),
    );
  }
}
