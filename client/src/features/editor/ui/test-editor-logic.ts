import { Editor, type JSONContent } from "@tiptap/react";
import { it, onTestFinished } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { video } from "./test-youtube-references";
import type { BackgroundModuleRemoteInterfaces } from "@/features/core/live/background-worker/types";
import { setupMockChrome } from "@/features/app-runtime/utils/mock-chrome";
import type { ErrorHandlingBackgroundEvent } from "@/features/error-handling/logic/types";
import { OptionsScriptGlobalUILogic } from "@/features/global-ui-state/ui/options-script-global-ui-logic";
import { createGlobalUIPluginFactories } from "@/features/app-runtime/ui/create-global-ui-plugin-factories";
import { WebExtensionService } from "@/features/web-extension-api/services/web-extension-service";
import {
  createRpcClient,
  createRpcServer,
} from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { DirectRpcTransport } from "@/features/web-extension-rpc/utils/transports/direct";
import { setupContentScriptTestServices } from "@/features/core/live/services/content-script/test-content-script-services";
import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { MemexEditorLogic } from "./memex-editor-logic";
import type { MemexEditorLogicProps } from "../types";

export const EDITOR_ID = "test-editor";

type BackgroundAnswers = Record<
  string,
  Record<string, (...args: never[]) => Promise<unknown>>
>;

export const settle = (ms = 80) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

export const doc = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content,
});

/** The top-level nodes of a document, each as its type and its text or ID. */
export const outline = (content: JSONContent) =>
  (content.content ?? []).map((node) => {
    const parts = (node.content ?? [node]).map(
      (child) => child.text ?? child.attrs?.contentId ?? "",
    );
    return `${node.type}:${parts.join("|")}`;
  });

/**
 * Builds the editor Logic with the real global UI Logic and fake background
 * modules. `mount` gives it a real Tiptap editor, as the component does.
 */
export function setupEditor(options?: {
  inputs?: Partial<MemexEditorLogicProps>;
  background?: BackgroundAnswers;
  prepare?: (globalLogic: OptionsScriptGlobalUILogic) => void;
}) {
  const errors: ErrorHandlingBackgroundEvent[] = [];
  const errorEvents = new EventEmitter<ErrorHandlingBackgroundEvent>();
  errorEvents.listen((event) => {
    errors.push(event);
  });
  const runtimeConfig = createAppRuntimeConfig();
  const webExtAPIs = setupMockChrome({
    tabId: 1,
    baseUrl: runtimeConfig.publicOrigin,
  });
  const rpcTransport = new DirectRpcTransport();
  createRpcServer(rpcTransport, {
    ...Object.fromEntries(
      Object.entries(options?.background ?? {}).map(([name, methods]) => [
        name,
        { events: new EventEmitter<unknown>(), remoteInterface: methods },
      ]),
    ),
    errorHandling: { events: errorEvents, remoteInterface: {} },
  });
  const bgModules =
    createRpcClient<BackgroundModuleRemoteInterfaces>(rpcTransport);
  const services = {
    ...setupContentScriptTestServices({
      webExtAPIs,
      window,
      document,
      runtimeConfig,
      bgModules,
    }),
    logger: new MemoryLoggerService(),
    webExtension: new WebExtensionService({ runtime: webExtAPIs.runtime }),
  };
  const globalLogic = new OptionsScriptGlobalUILogic({
    services,
    bgModules,
    rpcTransport,
    createPluginFactories: createGlobalUIPluginFactories,
    initialInputs: {},
  });
  globalLogic.addContentEntitiesToCache([video]);
  options?.prepare?.(globalLogic);

  const events = new EventEmitter<ExtUIEvent>();
  const seenEvents: ExtUIEvent[] = [];
  events.listen((event) => {
    seenEvents.push(event);
  });
  const calls: string[] = [];
  const inputs: MemexEditorLogicProps = {
    events,
    commandActions: {
      addContentEntitiesToCache: (entities) =>
        globalLogic.addContentEntitiesToCache(entities),
      setActiveEditorId: (editorId) => globalLogic.setActiveEditorId(editorId),
    },
    editorId: EDITOR_ID,
    editable: true,
    context: "notes",
    onConfirm: (confirmOptions) => {
      calls.push(`confirm:${JSON.stringify(confirmOptions ?? null)}`);
    },
    onCancel: () => {
      calls.push("cancel");
    },
    onEditorReady: () => {
      calls.push("ready");
    },
    onInitialDisplayReady: () => {
      calls.push("display");
    },
    ...options?.inputs,
  };
  const logic = new MemexEditorLogic({
    services,
    globalLogic,
    bgModules,
    storage: undefined as never,
    initialInputs: inputs,
  });
  const wrapper = document.createElement("div");
  document.body.append(wrapper);

  const mount = async () => {
    await logic.initialize();
    logic.setEditorWrapper(wrapper);
    const editor = new Editor({
      ...logic.getEditorOptions(),
      element: wrapper,
    });
    onTestFinished(async () => {
      await logic.cleanup();
      editor.destroy();
      wrapper.remove();
    });
    await settle();
    return editor;
  };

  return {
    bgModules,
    calls,
    errors,
    events,
    globalLogic,
    inputs,
    logic,
    mount,
    seenEvents,
    services,
    wrapper,
  };
}
