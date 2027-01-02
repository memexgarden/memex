import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import type { RpcEvent } from "@/features/web-extension-rpc/types";

type AuthEvent = Parameters<
  Parameters<BackgroundModuleRemoteInterfaces["auth"]["events"]["listen"]>[0]
>[0];

/** Follows who is signed in, as the background announces it to each tab. */
export function followStandbyAccount({
  runtime,
  onChangeStart,
  onAnnounced,
}: {
  runtime: Pick<typeof chrome.runtime, "onMessage">;
  /**
   * Whatever the person did until now belongs to the account before. A save
   * would already go to the next one, whose profile can still load.
   */
  onChangeStart(): void;
  /** `isOther` is false when only the start of the background tells it. */
  onAnnounced(isOther: boolean): void;
}) {
  /** Undefined until an account event or an answer tells it. */
  let userId: string | null | undefined;

  /** Any other result than undefined tells Chrome that an answer follows. */
  const handleMessage = (message: RpcEvent): undefined => {
    if (message?.type !== "RPC_EVENT" || message.moduleName !== "auth") return;
    const event = message.args[0] as AuthEvent;
    if (event.type === "accountChangeStarted") onChangeStart();
    if (event.type !== "authStateChanged") return;
    const previous = userId;
    userId = event.user?.id ?? null;
    const isOther = previous !== undefined && previous !== userId;
    if (isOther) onChangeStart();
    onAnnounced(isOther);
  };
  runtime.onMessage.addListener(handleMessage);

  return {
    getUserId: () => userId,
    setUserId(next: string | null): void {
      userId = next;
    },
    stop: () => runtime.onMessage.removeListener(handleMessage),
  };
}
