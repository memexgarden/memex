import { Effect } from "effect";
import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const migrationRunnerEntry = path.join(
  repoRoot,
  "server/scripts/database/migrate.mjs",
);

export const bundleMigrationRunner = Effect.fnUntraced(function* (outfile) {
  const destination = path.resolve(outfile);
  yield* Effect.promise(() =>
    mkdir(path.dirname(destination), { recursive: true }),
  );
  yield* Effect.promise(() =>
    build({
      absWorkingDir: repoRoot,
      entryPoints: [migrationRunnerEntry],
      outfile: destination,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node24",
      external: ["pg"],
      legalComments: "none",
      treeShaking: true,
    }),
  );
});

if (import.meta.main) {
  const outfile = process.argv[2];
  if (!outfile) {
    throw new Error(
      "Usage: node scripts/build-tools/bundle-migration-runner.mjs <outfile>",
    );
  }
  await Effect.runPromise(bundleMigrationRunner(outfile));
}
