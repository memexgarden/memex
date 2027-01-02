import { cdpSend, type CdpTargetInfo } from "./cdp.ts";

/** What the extension's storage keeps of its servers, by their address. */
export interface StoredServers {
  active: string | null;
  versions: Record<string, string>;
  /** The email of the account each stored session belongs to. */
  accounts: Record<string, string>;
  /** Why a server and the extension do not fit together. Others are not in it. */
  warnings: Partial<Record<string, string>>;
  /** Whether a server waits for the person, or for the end of its sign-in. */
  hasPendingSignIn: boolean;
  hasBlockedUpdate: boolean;
}

/** Reads the storage through the service worker: evidence only, never a token. */
export async function readStoredServers(
  worker: CdpTargetInfo,
): Promise<StoredServers> {
  const { result } = await cdpSend<{ result: { value?: StoredServers } }>(
    worker.webSocketDebuggerUrl,
    "Runtime.evaluate",
    {
      expression: `chrome.storage.local.get(null).then((items) => {
        const store = items["memex-self-hosting:backend-profiles:v1"];
        const checks = items["memex-self-hosting:compatibility:v1"] ?? {};
        const origin = ({ discovery }) => discovery.publicOrigin;
        const profiles = store?.profiles ?? [];
        const active = profiles.find(({ id }) => id === store.activeProfileId);
        const sessions = Object.entries(items).filter(([key]) =>
          key.startsWith("memex-auth:"));
        return {
          active: active ? origin(active) : null,
          versions: Object.fromEntries(profiles.map((profile) =>
            [origin(profile), profile.discovery.serverVersion])),
          accounts: Object.fromEntries(sessions.map(([key, session]) =>
            [key.split(":").slice(2).join(":"),
              JSON.parse(session).user.email])),
          warnings: Object.fromEntries(profiles
            .filter(({ id }) => checks[id]?.blocked)
            .map((profile) => [origin(profile), checks[profile.id].message])),
          hasPendingSignIn: [
            "memex-self-hosting:pending-pairing:v1",
            "memex-self-hosting:pending-connect-requests:v1",
          ].some((key) => Object.keys(items[key] ?? {}).length > 0),
          hasBlockedUpdate: "memex-self-hosting:blocked-update:v1" in items,
        };
      })`,
      awaitPromise: true,
      returnByValue: true,
    },
  );
  if (!result.value) {
    throw new Error("The extension storage did not answer");
  }
  return result.value;
}

/** Lets the stored access token run out, as it does while a computer sleeps. */
export async function expireStoredSessions(
  worker: CdpTargetInfo,
): Promise<void> {
  const { exceptionDetails } = await cdpSend<{ exceptionDetails?: unknown }>(
    worker.webSocketDebuggerUrl,
    "Runtime.evaluate",
    {
      expression: `chrome.storage.local.get(null).then((items) =>
        chrome.storage.local.set(Object.fromEntries(Object.entries(items)
          .filter(([key]) => key.startsWith("memex-auth:"))
          .map(([key, session]) => [key, JSON.stringify({
            ...JSON.parse(session), expires_at: 1, expires_in: 0 })]))))`,
      awaitPromise: true,
    },
  );
  if (exceptionDetails) {
    throw new Error("The stored sessions of the extension did not change");
  }
}
