export function parseEnvironment(source: string): Record<string, string>;
export function readOptionalTextFile(filePath: string): string | undefined;
export function withoutSingleHostValues(
  environment: Record<string, string>,
): Record<string, string>;
export function requireRailpackSource(sourceMode: string | undefined): void;
