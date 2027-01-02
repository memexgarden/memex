/* global URL */
// Runs before the packages are installed, so it imports nothing.

const WRITERS_STOPPED_FLAG = "--writers-stopped";

export class OperatorError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "OperatorError";
  }
}

function postgresIdentifier(value, label) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new Error(`${label} must be a PostgreSQL identifier`);
  }
  return value;
}

export function quotePostgresIdentifier(value) {
  return `"${value}"`;
}

/** The database that a restore replaces. */
export function readRestoreTarget(env) {
  const databaseUrl = env.MEMEX_DATABASE_URL?.trim();
  return {
    host: databaseUrl
      ? new URL(databaseUrl).host
      : `${env.POSTGRES_HOST || "127.0.0.1"}:${env.POSTGRES_PORT || "54322"}`,
    databaseNameValue: postgresIdentifier(
      env.POSTGRES_DB || "postgres",
      "POSTGRES_DB",
    ),
    databaseOwnerValue: postgresIdentifier(
      env.POSTGRES_OWNER || "postgres",
      "POSTGRES_OWNER",
    ),
  };
}

/**
 * The runner cannot stop the services of a managed deployment. A write during
 * the restore would go to the new database and be lost if the restore fails.
 */
export function requireStoppedWriters(env, args) {
  const isManaged = env.MEMEX_MANAGED_DEPLOYMENT === "true";
  if (!isManaged || args.includes(WRITERS_STOPPED_FLAG)) return;
  const { host, databaseNameValue } = readRestoreTarget(env);
  throw new OperatorError(
    `Nothing was changed. This restore replaces the database "${databaseNameValue}" on ${host}, and Memex cannot stop the services of a managed deployment. Stop every service that writes to it, then run the command again with ${WRITERS_STOPPED_FLAG}.`,
  );
}
