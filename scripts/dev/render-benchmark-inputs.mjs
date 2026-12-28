import { inputKey } from "../../testing/performance/project.mjs";

/**
 * Files outside the registered paths that the benchmark bundle or its Vite
 * config reads. A change here alone starts no benchmark, but a pass of
 * another commit is valid only while these files are the same too.
 */
export const BUNDLE_PATHS = [
  ".nvmrc",
  "tsconfig.json",
  "config/",
  "scripts/build-tools/",
  "scripts/checks/react-compiler-config.mjs",
  "scripts/dev/local-web-origin.mjs",
  "server/src/features/core/utils/",
  "server/src/features/self-hosting/runtime/",
];

/** Identifies all files that decide the result of a measurement. */
export function measurementKey(project) {
  return inputKey({
    ...project,
    paths: {
      ...project.paths,
      include: [...project.paths.include, ...BUNDLE_PATHS],
    },
  });
}
