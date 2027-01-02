import { readFile, readdir, rename } from "node:fs/promises";
import path from "node:path";
import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { requestAdmin } from "../../../../server/launcher/admin-client.mjs";
import { presetForRequest } from "../../../../server/launcher/admin-presets.mjs";
import {
  readReleaseTrust,
  selectSignedRelease,
} from "../../../../server/launcher/admin-release.mjs";
import { applyUpdate } from "./apply-update.mjs";
import { io } from "./backup-retention.mjs";

const update = Effect.fnUntraced(function* (context, { fromStdin, version }) {
  const trust = readReleaseTrust(context.installRoot);
  // A killed worker can leave the queue entry after the helper has switched
  // the release. Only check the live server in that case. Never reinstall it.
  if (version && version === trust.version) {
    return yield* applyUpdate({
      ...context.updateOptions({ version }),
      resumeInstalled: Effect.gen(function* () {
        const url = new URL(
          "/.well-known/mem?schemaVersion=2",
          context.discoveryOrigin,
        );
        const response = yield* io((signal) =>
          fetch(url, {
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
          }),
        );
        if (
          !response.ok ||
          (yield* io(() => response.json())).serverVersion !== version
        )
          throw new Error("The server is not running the installed release");
      }),
    });
  }
  let manifest;
  if (fromStdin) {
    manifest = JSON.parse(readFileSync(0, "utf8"));
  } else {
    const response = yield* io((signal) =>
      fetch(trust.releaseManifestUrl, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      }),
    );
    if (!response.ok)
      throw new Error(`Release manifest returned HTTP ${response.status}`);
    manifest = yield* io(() => response.json());
  }
  const { release } = selectSignedRelease(manifest, trust);
  if (version !== undefined && release.version !== version) {
    throw new Error(
      "The requested update no longer matches the signed release. Check for updates again.",
    );
  }
  yield* applyUpdate({
    ...context.updateOptions(release),
    installSignedRelease: requestAdmin({ operation: "update", manifest }),
  });
});

const processOne = Effect.fnUntraced(function* (context) {
  const { operationsDirectory, atomicJson, log, waitForPublicReadiness } =
    context;
  const entries = yield* io(() => readdir(operationsDirectory));
  const filename = entries
    .sort()
    .find(
      (name) =>
        name === "update-request.json" ||
        /^performance-request-.*\.json$/.test(name),
    );
  if (!filename) return;
  const file = path.join(operationsDirectory, filename);
  let error = "Cannot read the queued Memex settings request.";
  const work = Effect.gen(function* () {
    const request = JSON.parse(yield* io(() => readFile(file, "utf8")));
    if (filename === "update-request.json") {
      error =
        "The update failed. Check the signed release and the Memex admin service journal.";
      if (!request.release?.version) throw new Error("Missing update version");
      yield* update(context, { version: request.release.version });
    } else {
      error =
        "Select a built-in performance preset on this systemd installation.";
      const preset = presetForRequest(request);
      error =
        "The performance change failed. Check the Memex admin service journal.";
      yield* requestAdmin({ operation: "performance", preset });
      yield* io(() => waitForPublicReadiness());
    }
    error = "Cannot mark the Memex settings request complete.";
    yield* io(() => rename(file, file + ".complete"));
  });
  yield* work.pipe(
    Effect.catchCause(() => {
      log(error);
      return Effect.gen(function* () {
        yield* io(() =>
          atomicJson(file + ".error", {
            failedAt: new Date().toISOString(),
            error,
          }),
        );
        yield* io(() => rename(file, file + ".failed"));
        return yield* Effect.fail(new Error(error));
      });
    }),
  );
});

export function adminOperation({ command, argument, ...context }) {
  return command === "admin-update"
    ? update(context, { fromStdin: argument === "-" })
    : processOne(context);
}
