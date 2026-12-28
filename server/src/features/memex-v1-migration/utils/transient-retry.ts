import { Schedule } from "effect";
import { getMigrationErrorMessage } from "./migration-error-message";

const BUSY_DATABASE_MESSAGES = [
  "lock timeout",
  "could not obtain lock",
  "canceling statement due to statement timeout",
  "could not query the database for the schema cache",
];

function isBusyDatabaseError(error: unknown): boolean {
  let current: unknown = error;
  const seen = new Set<unknown>();

  while (current && !seen.has(current)) {
    seen.add(current);
    if (typeof current === "string") return isBusyDatabaseMessage(current);
    if (typeof current !== "object") return false;
    const candidate = current as {
      code?: unknown;
      message?: unknown;
      details?: unknown;
      hint?: unknown;
      cause?: unknown;
    };
    const message = [candidate.message, candidate.details, candidate.hint]
      .filter((value): value is string => typeof value === "string")
      .join(" ");
    if (
      candidate.code === "55P03" ||
      (candidate.code === "57014" && /statement timeout/i.test(message)) ||
      isBusyDatabaseMessage(message)
    ) {
      return true;
    }
    current = candidate.cause;
  }

  return false;
}

function isBusyDatabaseMessage(message: string): boolean {
  const text = message.toLowerCase();
  return BUSY_DATABASE_MESSAGES.some((busy) => text.includes(busy));
}

/** A busy database, or V1 storage that was away for a moment. */
function isTransientMigrationError(error: unknown): boolean {
  return (
    isBusyDatabaseError(error) ||
    /fetch failed|\((429|5\d\d)\)/.test(getMigrationErrorMessage(error))
  );
}

export const TRANSIENT_RETRY = {
  times: 2,
  schedule: Schedule.exponential("1 second"),
  while: isTransientMigrationError,
};
