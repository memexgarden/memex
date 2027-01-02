import type {
  RpcRequest,
  RpcRuntimeEvents,
} from "@/features/web-extension-rpc/types";
import { RPC_CALL_PORT_NAME } from "@/features/web-extension-rpc/utils/web-extension-rpc-call-attempt";

type Port = chrome.runtime.Port;

/**
 * Gives a port whose request came already to the transport of the in-page UI,
 * which gets the request when it listens.
 */
function replayPort(port: Port, request: RpcRequest, isAnswered: boolean) {
  const replayed: Port = {
    name: port.name,
    sender: port.sender,
    onDisconnect: port.onDisconnect,
    postMessage: (message) => {
      if (!isAnswered) port.postMessage(message);
    },
    disconnect: () => port.disconnect(),
    onMessage: {
      ...port.onMessage,
      addListener: (receive) =>
        queueMicrotask(() => receive(request, replayed)),
      removeListener: () => {},
    },
  };
  return replayed;
}

/**
 * Keeps the calls of the background until the in-page UI answers them, so that
 * none falls in between. The transport of the UI listens to `runtimeEvents`.
 */
export function holdStandbyCalls({
  runtime,
  answer,
  onUiCall,
}: {
  runtime: Pick<typeof chrome.runtime, "onConnect" | "onMessage">;
  /** The answer that needs no UI. `isAlsoForUi` also gives the call to the UI. */
  answer(
    request: RpcRequest,
  ): { result?: unknown; isAlsoForUi?: boolean } | null;
  /** Gets each call that waits, and delivers it when the UI is there. */
  onUiCall(deliver: () => void, isAnswered: boolean): void;
}) {
  const uiListeners = new Set<(port: Port) => void>();
  let isUiThere = false;

  const handleConnect = (port: Port): void => {
    if (!port.name.startsWith(RPC_CALL_PORT_NAME)) return;
    let isClosed = false;
    port.onDisconnect.addListener(() => {
      isClosed = true;
    });
    const deliver = (request: RpcRequest, isAnswered: boolean) => {
      if (isClosed && !isAnswered) return;
      for (const listener of uiListeners) {
        listener(replayPort(port, request, isAnswered));
      }
    };
    const handleRequest = (request: RpcRequest): void => {
      port.onMessage.removeListener(handleRequest);
      // The port can be older than the handover that its request comes after.
      if (isUiThere) {
        deliver(request, false);
        return;
      }
      const own = answer(request);
      if (own) {
        port.postMessage({
          type: "RPC_RESPONSE",
          id: request.id,
          result: own.result,
        });
      }
      if (!own || own.isAlsoForUi) {
        onUiCall(() => deliver(request, own !== null), own !== null);
      }
    };
    port.onMessage.addListener(handleRequest);
  };
  runtime.onConnect.addListener(handleConnect);

  const runtimeEvents: RpcRuntimeEvents = {
    onMessage: runtime.onMessage as RpcRuntimeEvents["onMessage"],
    onConnect: {
      addListener: (listener) => {
        uiListeners.add(listener);
        if (isUiThere) runtime.onConnect.addListener(listener);
      },
      removeListener: (listener) => {
        uiListeners.delete(listener);
        runtime.onConnect.removeListener(listener);
      },
    },
  };
  const stop = () => runtime.onConnect.removeListener(handleConnect);
  return {
    runtimeEvents,
    stop,
    /** The in-page UI answers from now on. */
    release(): void {
      isUiThere = true;
      stop();
      for (const listener of uiListeners) {
        runtime.onConnect.addListener(listener);
      }
    },
  };
}
