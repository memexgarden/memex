export function migrationId(name: string): string | undefined;
export function sourceOrder(
  root: string,
  files: readonly string[],
  ref?: string | null,
): string[];
export function revisionOrder(root: string, ref?: string | null): string[];
export function migrationNames(dir: string): string[];
export function writeMigrationOrder(
  root: string,
  dir: string,
  partial?: boolean,
): void;
