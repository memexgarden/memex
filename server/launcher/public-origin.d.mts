import type { Effect } from "effect";

export const DEFAULT_PUBLIC_ORIGIN: string;
export function parsePublicOrigin(value: string): {
  publicOrigin: string;
  local: boolean;
};
export function buildOriginEnvironment(value: string): Record<string, string>;
export function isPublicAddress(address: string): boolean;
export function domainOrigin(value: string): string;
export function discoverPublicOrigin(
  env: NodeJS.ProcessEnv,
  host?: string,
  interfaces?: Record<
    string,
    { address: string; internal: boolean }[] | undefined
  >,
  resolve?: (name: string) => Effect.Effect<string[], unknown>,
): Effect.Effect<string, Error>;
