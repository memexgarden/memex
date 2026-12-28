import { generateUUID } from "@app/common/features/core/utils/generate-uuid";
import type {
  RpcEvent,
  RpcRequest,
  RpcRuntimeEvents,
} from "@/features/web-extension-rpc/types";
import {
  RPC_CALL_PORT_NAME,
  RpcReceiverUnavailableError,
  startWebExtensionRpcCallAttempt,
} from "@/features/web-extension-rpc/utils/web-extension-rpc-call-attempt";

interface ServedCalls {
  /** The calls that the standby answers itself, by module and method. */
  answers: Record<
    string,
    Record<string, (...args: never[]) => Promise<unknown>>
  >;
  /** The calls that only the in-page UI can answer. */
  uiCalls: Record<string, Record<string, true>>;
  /** Gets each of them, and delivers it when the UI is there. */
  callUi(deliver: () => void): void;
}

type Connection = Pick<
  chrome.runtime.Port,
  "name" | "sender" | "postMessage" | "disconnect" | "onDisconnect"
>;

/** A call that waits for the in-page UI. */
interface WaitingCall {
  connection: Connection;
  request: RpcRequest;
  isClosed: boolean;
}

const CALL_TIMEOUT_MS = 30_000;
const RETRY_DELAY_MS = 1_000;
const MAX_RETRIES = 3;

/**
 * Talks to the background for the standby, with the messages of
 * `WebExtensionRpcTransport`, but without its size. While the in-page UI loads,
 * its own transport connects to `uiEvents`. It gets the calls that only the UI
 * can answer, and all calls after `release()`, so none falls in between.
 * Its promises run without Effect. Reviewed: RX-15
 */
export class StandbyChannel {
  private readonly uiListeners = new Set<(port: chrome.runtime.Port) => void>();
  private served: ServedCalls | null = null;
  private isUiThere = false;

  /** Where the transport of the in-page UI listens. */
  readonly uiEvents: RpcRuntimeEvents = {
    onMessage: {
      addListener: (listener) =>
        this.runtime.onMessage.addListener(listener as never),
      removeListener: (listener) =>
        this.runtime.onMessage.removeListener(listener as never),
    },
    onConnect: {
      addListener: (listener) => {
        this.uiListeners.add(listener);
        if (this.isUiThere) this.runtime.onConnect.addListener(listener);
      },
      removeListener: (listener) => {
        this.uiListeners.delete(listener);
        this.runtime.onConnect.removeListener(listener);
      },
    },
  };

  constructor(
    private readonly runtime: Pick<
      typeof chrome.runtime,
      "onConnect" | "onMessage" | "sendMessage"
    >,
  ) {}

  /** Sends the call again only when it did not reach the background. */
  async call<Result>(
    moduleName: string,
    methodName: string,
    args: unknown[],
    signal: AbortSignal,
  ): Promise<Result> {
    for (let attempt = 0; ; attempt += 1) {
      const current = startWebExtensionRpcCallAttempt({
        request: {
          type: "RPC_REQUEST",
          id: generateUUID(),
          moduleName,
          methodName,
          args,
        },
        attempt,
        tabId: undefined,
        signal,
        timeoutMs: CALL_TIMEOUT_MS,
        trace: () => {},
        onStreamEnd: () => {},
        onStreamError: () => {},
      });
      try {
        return (await current.promise) as Result;
      } catch (error) {
        const isUndelivered =
          !current.sent || error instanceof RpcReceiverUnavailableError;
        if (!isUndelivered || signal.aborted || attempt >= MAX_RETRIES) {
          throw error;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      signal.throwIfAborted();
    }
  }

  listen<Event>(
    moduleName: string,
    listener: (event: Event) => void,
  ): () => void {
    const handleMessage = (message: RpcEvent) => {
      if (message?.type === "RPC_EVENT" && message.moduleName === moduleName) {
        listener(message.args[0] as Event);
      }
      // Any other result would tell Chrome that an answer follows.
      return undefined;
    };
    this.runtime.onMessage.addListener(handleMessage);
    return () => this.runtime.onMessage.removeListener(handleMessage);
  }

  async emit(moduleName: string, event: unknown): Promise<void> {
    const message: RpcEvent = {
      type: "RPC_EVENT",
      moduleName,
      event: "event",
      args: [event],
    };
    try {
      await this.runtime.sendMessage(message);
    } catch {
      // Nobody can hear it after an update of the extension.
    }
  }

  /** Answers the calls of the background until the in-page UI does. */
  serve(calls: ServedCalls): void {
    this.served = calls;
    this.runtime.onConnect.addListener(this.handleConnect);
  }

  /** Gives the UI a call as the background does. Nobody hears the answer. */
  deliver(moduleName: string, methodName: string, args: unknown[]): void {
    this.deliverCall({
      connection: {
        name: RPC_CALL_PORT_NAME,
        sender: undefined,
        postMessage: () => {},
        disconnect: () => {},
        onDisconnect: NO_EVENT,
      },
      request: { type: "RPC_REQUEST", id: "", moduleName, methodName, args },
      isClosed: false,
    });
  }

  /** The in-page UI answers from now on. */
  release(): void {
    this.isUiThere = true;
    this.runtime.onConnect.removeListener(this.handleConnect);
    for (const listener of this.uiListeners) {
      this.runtime.onConnect.addListener(listener);
    }
  }

  /** The standby answers no more. The UI keeps its events. */
  stop(): void {
    this.runtime.onConnect.removeListener(this.handleConnect);
  }

  private readonly handleConnect = (port: chrome.runtime.Port): void => {
    if (!port.name.startsWith(RPC_CALL_PORT_NAME)) return;
    const handleRequest = (request: RpcRequest) => {
      port.onMessage.removeListener(handleRequest);
      // The port can be older than the handover that its call comes after.
      if (this.isUiThere) {
        this.deliverCall({ connection: port, request, isClosed: false });
        return;
      }
      const { id, moduleName, methodName, args } = request;
      const answer = this.served?.answers[moduleName]?.[methodName] as
        ((...args: unknown[]) => Promise<unknown>) | undefined;
      if (answer) {
        void answer(...args).then((result) =>
          port.postMessage({ type: "RPC_RESPONSE", id, result }),
        );
      } else if (this.served?.uiCalls[moduleName]?.[methodName]) {
        const call: WaitingCall = {
          connection: port,
          request,
          isClosed: false,
        };
        port.onDisconnect.addListener(() => {
          call.isClosed = true;
        });
        this.served.callUi(() => this.deliverCall(call));
      }
    };
    port.onMessage.addListener(handleRequest);
  };

  private deliverCall({ connection, request, isClosed }: WaitingCall): void {
    if (isClosed) return;
    for (const listener of this.uiListeners) {
      const port: chrome.runtime.Port = {
        name: connection.name,
        sender: connection.sender,
        onDisconnect: connection.onDisconnect,
        postMessage: connection.postMessage.bind(connection),
        disconnect: () => connection.disconnect(),
        onMessage: {
          ...NO_EVENT,
          addListener: (receive: (message: unknown, port: never) => void) =>
            queueMicrotask(() => receive(request, port as never)),
        },
      };
      listener(port);
    }
  }
}

/** An event of Chrome that never happens. */
const NO_EVENT = {
  addListener: () => {},
  removeListener: () => {},
  hasListener: () => false,
  hasListeners: () => false,
  getRules: () => {},
  addRules: () => {},
  removeRules: () => {},
} as unknown as chrome.runtime.Port["onDisconnect"] &
  chrome.runtime.Port["onMessage"];
