import { build } from "esbuild";
import { writeFile } from "fs/promises";
import { resolve } from "path";
import { clientDir } from "../paths";

const APP_SHELL_SERVICE_WORKER_ENTRY = resolve(
  clientDir,
  "touchpoints/web/app-shell-service-worker.js",
);

export async function bundleAppShellServiceWorker(options?: {
  minify?: boolean;
}): Promise<string> {
  const result = await build({
    absWorkingDir: clientDir,
    entryPoints: [APP_SHELL_SERVICE_WORKER_ENTRY],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    write: false,
    minify: options?.minify ?? false,
    legalComments: "none",
    treeShaking: true,
  });
  const [output] = result.outputFiles;
  if (!output) {
    throw new Error("App shell service worker bundle produced no output");
  }
  return output.text;
}

export async function writeBundledAppShellServiceWorker(options: {
  outDir: string;
  minify?: boolean;
}): Promise<void> {
  const code = await bundleAppShellServiceWorker({
    minify: options.minify,
  });
  await writeFile(resolve(options.outDir, "app-shell-service-worker.js"), code);
}
