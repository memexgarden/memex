import { existsSync, readFileSync } from "node:fs";

export function parseEnvironment(source) {
  return Object.fromEntries(
    source.split(/\r?\n/).flatMap((line) => {
      const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/);
      if (!match) return [];
      let value = match[2];
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1).replaceAll("\\n", "\n");
      } else if (
        value.length >= 2 &&
        value.startsWith("'") &&
        value.endsWith("'")
      ) {
        value = value.slice(1, -1);
      }
      return [[match[1], value]];
    }),
  );
}

export function readOptionalTextFile(filePath) {
  if (!existsSync(filePath)) return undefined;
  const trimmed = readFileSync(filePath, "utf8").trim();
  return trimmed || undefined;
}

/**
 * configure.mjs writes the addresses and the file storage of one Linux host.
 * On Railway they would keep files in a container without a volume, which the
 * next deployment removes, and look for search in the wrong container.
 */
export function withoutSingleHostValues(environment) {
  const kept = { ...environment };
  if (kept.MEMEX_OBJECT_STORAGE_BACKEND === "posix") {
    delete kept.MEMEX_OBJECT_STORAGE_BACKEND;
    delete kept.MEMEX_OBJECT_STORAGE_BUCKET;
    delete kept.MEMEX_OBJECT_STORAGE_REGION;
  }
  if (kept.QDRANT_URL?.startsWith("http://127.0.0.1:")) {
    delete kept.QDRANT_URL;
    delete kept.QDRANT_PRIVATE_HTTP_HOST;
  }
  return kept;
}

/** Railpack is the only way that this plan deploys. */
export function requireRailpackSource(sourceMode) {
  if (!sourceMode || sourceMode === "railpack") return;
  throw new Error(
    `MEMEX_RAILWAY_SOURCE_MODE=${sourceMode} is not supported. Railway builds Memex with Railpack. Remove the setting.`,
  );
}
