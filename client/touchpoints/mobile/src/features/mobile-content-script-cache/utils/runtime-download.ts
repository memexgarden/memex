import { Effect } from "effect";
import {
  attempt,
  withRequestLimit,
} from "~/features/core/utils/with-request-limit";
import type {
  MobileContentScriptFetchResponse,
  MobileContentScriptServiceInterface,
} from "../services/types";
import type {
  MobileContentScriptManifest,
  MobileContentScriptStageManifest,
} from "../types";
import {
  parseManifest,
  validateManifestCompatibility,
} from "./runtime-manifest";

const MANIFEST_TIMEOUT_MS = 30_000;
/** A slow connection needs more time for a script of some megabytes. */
const SCRIPT_TIMEOUT_MS = 120_000;

function download<A>(params: {
  service: MobileContentScriptServiceInterface;
  url: string;
  cache?: "no-store";
  name: string;
  timeoutMs: number;
  read: (response: MobileContentScriptFetchResponse) => Promise<A>;
}): Effect.Effect<A, unknown> {
  const { service, url, cache, name, timeoutMs, read } = params;
  return withRequestLimit({
    timeoutMs,
    timeoutMessage: `${name} fetch timed out`,
    request: (signal) =>
      Effect.gen(function* () {
        const response = yield* attempt(() =>
          service.fetch(url, { ...(cache ? { cache } : {}), signal }),
        );
        if (!response.ok) {
          return yield* Effect.fail(
            new Error(`${name} fetch failed: ${response.status}`),
          );
        }
        return yield* attempt(() => read(response));
      }),
  });
}

async function sourceMatchesSha256(
  service: MobileContentScriptServiceInterface,
  source: string,
  sha256: string | undefined,
): Promise<boolean> {
  if (!sha256) {
    return true;
  }

  const expected = sha256.trim();
  // SHA-256 is 64 characters in hex and 44 in padded base64. Hex compares
  // case-insensitively; base64 is case-sensitive and compares exactly.
  if (expected.length === 64) {
    const actual = await service.calculateSha256(source, "hex");
    return actual.toLowerCase() === expected.toLowerCase();
  }
  return (await service.calculateSha256(source, "base64")) === expected;
}

/** Fetches the manifest and checks that this app can run its bundle. */
export function fetchCompatibleManifest(params: {
  service: MobileContentScriptServiceInterface;
  manifestUrl: string;
  appVersion: string;
  isProduction: boolean;
}): Effect.Effect<MobileContentScriptManifest, unknown> {
  return download({
    service: params.service,
    url: params.manifestUrl,
    cache: "no-store",
    name: "Mobile sidebar manifest",
    timeoutMs: MANIFEST_TIMEOUT_MS,
    read: (response) => response.json(),
  }).pipe(
    Effect.flatMap((json) =>
      Effect.try({
        try: () => {
          const manifest = parseManifest(json);
          if (!manifest) {
            throw new Error("Mobile sidebar manifest is invalid");
          }
          validateManifestCompatibility({
            manifest,
            manifestUrl: params.manifestUrl,
            appVersion: params.appVersion,
            isProduction: params.isProduction,
          });
          return manifest;
        },
        catch: (error) => error,
      }),
    ),
  );
}

/** Fetches one script and checks it against its manifest hash. */
export function fetchScript(params: {
  service: MobileContentScriptServiceInterface;
  stage: MobileContentScriptStageManifest;
}): Effect.Effect<string, unknown> {
  const { service, stage } = params;
  return Effect.gen(function* () {
    const source = yield* download({
      service,
      url: stage.scriptUrl,
      name: "Mobile sidebar script",
      timeoutMs: SCRIPT_TIMEOUT_MS,
      read: (response) => response.text(),
    });
    if (!source.trim()) {
      return yield* Effect.fail(new Error("Mobile sidebar script was empty"));
    }
    const matches = yield* attempt(() =>
      sourceMatchesSha256(service, source, stage.sha256),
    );
    if (!matches) {
      return yield* Effect.fail(
        new Error("Mobile sidebar script hash did not match manifest"),
      );
    }
    return source;
  });
}

/** Fetches the development script, which has no manifest and no hash. */
export function fetchDirectScript(params: {
  service: MobileContentScriptServiceInterface;
  scriptUrl: string;
}): Effect.Effect<string, unknown> {
  return Effect.gen(function* () {
    const source = yield* download({
      service: params.service,
      url: params.scriptUrl,
      cache: "no-store",
      name: "Mobile sidebar direct script",
      timeoutMs: SCRIPT_TIMEOUT_MS,
      read: (response) => response.text(),
    });
    if (!source.trim()) {
      return yield* Effect.fail(
        new Error("Mobile sidebar direct script was empty"),
      );
    }
    return source;
  });
}
