export function getExtensionDevTargetOutDir(options: {
  rootDir: string;
  target: string;
}): string;

export function resetExtensionDevTargetOutDir(outDir: string): Promise<void>;

export function publishExtensionDevTargetOutput(options: {
  appDir: string;
  targetOutDir: string;
}): Promise<void>;

export function stopStaleExtensionDevWatchers(options: {
  appDir: string;
  lockScope: string;
  logPrefix: string;
  rootDir: string;
  targets: readonly string[];
}): Promise<void>;
