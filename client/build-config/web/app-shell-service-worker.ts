import { Effect } from "effect";
import { build } from "esbuild";
import { writeFile } from "fs/promises";
import { resolve } from "path";
import { clientDir } from "../paths";

const APP_SHELL_SERVICE_WORKER_ENTRY = resolve(
  clientDir,
  "touchpoints/web/app-shell-service-worker.js",
);

export const bundleAppShellServiceWorker = Effect.fnUntraced(
  function* (options?: { minify?: boolean }) {
    const result = yield* Effect.tryPromise({
      try: () =>
        build({
          absWorkingDir: clientDir,
          entryPoints: [APP_SHELL_SERVICE_WORKER_ENTRY],
          bundle: true,
          format: "iife",
          platform: "browser",
          target: "es2022",
          alias: {
            "@app/common": resolve(clientDir, "../common/src"),
          },
          write: false,
          minify: options?.minify ?? false,
          legalComments: "none",
          treeShaking: true,
        }),
      catch: (error) => error,
    });
    const [output] = result.outputFiles;
    if (!output) {
      return yield* Effect.fail(
        new Error("App shell service worker bundle produced no output"),
      );
    }
    return output.text;
  },
);

export const writeBundledAppShellServiceWorker = Effect.fnUntraced(
  function* (options: { outDir: string; minify?: boolean }) {
    const code = yield* bundleAppShellServiceWorker({
      minify: options.minify,
    });
    yield* Effect.tryPromise({
      try: () =>
        writeFile(resolve(options.outDir, "app-shell-service-worker.js"), code),
      catch: (error) => error,
    });
  },
);
