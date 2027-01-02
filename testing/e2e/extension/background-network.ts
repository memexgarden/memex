import { CdpConnection, type CdpTargetInfo } from "./cdp.ts";

export interface BackgroundNetworkChange {
  /** Gives the background its normal connection back. */
  restore(): Promise<void>;
}

/**
 * Changes the network of the extension background until `restore()`. A
 * restarted worker has a normal connection again.
 */
export async function changeBackgroundNetwork(
  worker: CdpTargetInfo,
  { offline = false, latencyMs = 0 }: { offline?: boolean; latencyMs?: number },
): Promise<BackgroundNetworkChange> {
  const session = await CdpConnection.open(worker.webSocketDebuggerUrl);
  const emulate = (conditions: { offline: boolean; latency: number }) =>
    session.send("Network.emulateNetworkConditions", {
      ...conditions,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  await session.send("Network.enable");
  await emulate({ offline, latency: latencyMs });
  return {
    async restore() {
      try {
        await emulate({ offline: false, latency: 0 });
      } catch {
        // The worker stopped since: its new instance has a normal connection.
      } finally {
        session.close();
      }
    },
  };
}
