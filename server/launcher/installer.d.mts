import type { Effect } from "effect";

export function unpackArchive(
  archivePath: string,
  entry: {
    name: string;
    format: string;
    stripComponents?: number;
    binaryFilename?: string;
  },
  stagingDir: string,
): Promise<void>;
export function replaceInstallDir(options: {
  stagingDir: string;
  installDir: string;
  previousDir: string;
}): Effect.Effect<void, unknown>;
export function installPrograms(options: {
  cacheDir: string;
  targets?: string[];
  platform?: string;
  force?: boolean;
  includeOptional?: boolean;
  log?: (line: string) => void;
}): Promise<{ installDir: string; cached: boolean }[]>;
export function installSelfHostedNodeDependencies(options: {
  repoRoot: string;
  nodeBin?: string;
  force?: boolean;
  log?: (line: string) => void;
}): Effect.Effect<{ name: string; dir: string; cached: boolean }[], unknown>;
