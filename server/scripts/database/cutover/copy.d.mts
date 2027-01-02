import type { ChildProcessWithoutNullStreams } from "node:child_process";

export function psql(
  url: string,
  args: string[],
  options?: string,
): { child: ChildProcessWithoutNullStreams; done: Promise<void> };
