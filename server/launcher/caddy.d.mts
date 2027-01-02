export function injectLocalWorkersAccessLogTag(source: string): string;

export function applySelfHostedGatewayProxy(
  gateway: {
    env: Record<string, string>;
    beforeStart?: () => import("effect").Effect.Effect<unknown, unknown>;
  },
  config: {
    env: Record<string, string>;
    credentials: { authGatewaySecret: string };
    repoRoot: string;
    stateDir: string;
    dataDir: string;
  },
  serverPort: number,
): void;
