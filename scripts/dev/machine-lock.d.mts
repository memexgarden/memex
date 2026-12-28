export interface MachineLockOptions {
  root?: string;
  label?: string;
  pollMs?: number;
  log?: (message: string) => void;
}

export function defaultMachineLockRoot(
  env?: NodeJS.ProcessEnv,
  platform?: NodeJS.Platform,
): string;

export function takeMachineLock(
  names: string[],
  options?: MachineLockOptions,
): Promise<{ name: string; release: () => void }>;

export function takeTestServer(
  folder: string,
  readOffsets: () => number[],
  options?: MachineLockOptions,
): Promise<{ portOffset: number; release: () => void }>;
