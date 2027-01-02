import { realpathSync } from "node:fs";
import path from "node:path";

const INSTALLED_HOME = "/var/lib/memex";

function isLoopbackHost(host) {
  const normalized = String(host ?? "")
    .trim()
    .toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "localhost" ||
    normalized === "::1"
  );
}

/** Follows links. The end of a path that does not exist yet stays as it is. */
function resolveLinks(target) {
  try {
    return realpathSync(target);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const parent = path.dirname(target);
    return parent === target
      ? target
      : path.join(resolveLinks(parent), path.basename(target));
  }
}

export function assertSafeLocalReset(config) {
  if (config.mode !== "local") {
    throw new Error(
      `Refusing to reset database in mode "${config.mode}". db:reset is strictly limited to the local launcher database.`,
    );
  }
  if (!isLoopbackHost(config.pgHost)) {
    throw new Error(
      `Refusing to reset non-local Postgres host "${config.pgHost}". db:reset only resets the local launcher database.`,
    );
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(config.superuserDatabaseUrl);
  } catch {
    throw new Error(
      "Refusing to reset database: invalid superuserDatabaseUrl.",
    );
  }
  if (!isLoopbackHost(parsedUrl.hostname)) {
    throw new Error(
      `Refusing to reset remote database URL host "${parsedUrl.hostname}". Production and remote databases are protected.`,
    );
  }
  // The launcher home may be a link. A data folder that links out of it holds
  // the database of something else.
  const resolvedHome = resolveLinks(path.resolve(config.homeDir));
  const resolvedPgData = resolveLinks(path.resolve(config.pgDataDir));
  if (
    [path.resolve(config.homeDir), resolvedHome].some((home) =>
      [INSTALLED_HOME, resolveLinks(INSTALLED_HOME)].includes(home),
    )
  ) {
    throw new Error(
      "Refusing to reset /var/lib/memex. db:reset only resets the local development launcher database.",
    );
  }
  if (
    !resolvedPgData.startsWith(`${resolvedHome}${path.sep}`) ||
    resolvedPgData === resolvedHome
  ) {
    throw new Error(
      `Refusing to reset Postgres data dir "${resolvedPgData}" outside launcher home "${resolvedHome}".`,
    );
  }
}
