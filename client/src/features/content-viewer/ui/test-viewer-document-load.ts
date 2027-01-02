import { createClient } from "@supabase/supabase-js";
import { expect, onTestFinished, vi } from "vitest";
import type {
  CommonDatabase,
  CommonDatabaseClient,
} from "@app/common/features/core/database/database-client-types";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { setupMockChrome } from "@/features/app-runtime/utils/mock-chrome";
import { TestCloudFunctionsService } from "@/features/cloud-functions/services/test-cloud-functions-service";
import type { ContentScriptRemoteInterface } from "@/features/core/live/content-script/types";
import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
import { createPageInteractionsBackground } from "@/features/core/live/create-page-interactions-background";
import type { OptionsScriptRemoteInterface } from "@/features/core/live/options-script/types";
import { setupBackgroundTestServices } from "@/features/core/live/services/background/test-background-services";
import { setupStorage } from "@/features/core/live/storage";
import { createDatabaseService } from "@/features/core/live/storage/database-service";
import { findSavedPdfInLibrary } from "@/features/global-ui-state/utils/pdf-library-lookup";
import { GlobalUIStorage } from "@/features/global-ui-state/storage/global-ui-storage";
import type { PageInteractionsBackgroundRemoteInterface } from "@/features/page-interactions/logic/types";
import { installFakeChromeRuntime } from "@/features/web-extension-rpc/utils/test-fixtures/chrome-ports";
import { WebExtensionRpcTransport } from "@/features/web-extension-rpc/utils/transports/web-extension";
import {
  createRpcClient,
  createRpcServer,
} from "@/features/web-extension-rpc/utils/web-extension-rpc";
import { CryptoService } from "@app/common/features/core/services/crypto-service";
import { PdfSourceService } from "../services/pdf-source-service";
import { openTestContentViewerFilesStorage } from "../storage/open-test-content-viewer-files-storage";
import { ContentViewerPageLogic } from "./content-viewer-page-logic";
import type { ContentViewerPageInputs } from "./page-model";
import {
  createTestContentViewerInputs,
  createTestEntity,
} from "./test-content-viewer-page";

export const VIEWER_LOAD_API_URL = "http://127.0.0.1:54321";
export const VIEWER_LOAD_PDF_BYTES = new TextEncoder().encode("%PDF-1.7");
export const VIEWER_LOAD_REMOTE_PDF = createTestEntity("pdf", {
  type: "pdf",
  url: "https://example.com/paper.pdf",
});
export const VIEWER_LOAD_LOCAL_PDF = createTestEntity("pdf", {
  type: "pdf",
  title: "paper.pdf",
  url: "file:///home/me/paper.pdf",
});

let databases = 0;

/** The real page background behind the RPC of the extension. */
function setupBackground() {
  const db: CommonDatabaseClient = createClient<CommonDatabase>(
    VIEWER_LOAD_API_URL,
    "local-anon-key",
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        storageKey: `viewer-document-load-${++databases}`,
      },
      global: { fetch: async () => Response.json([]) },
    },
  );
  const webExtAPIs = setupMockChrome({
    tabId: 1,
    baseUrl: VIEWER_LOAD_API_URL,
  });
  const { connections } = installFakeChromeRuntime();
  const server = new WebExtensionRpcTransport({ defaultTimeoutMs: 0 });
  const client = new WebExtensionRpcTransport({ defaultTimeoutMs: 0 });
  const rpc = {
    contentScriptRpcClient:
      createRpcClient<ContentScriptRemoteInterface>(server),
    optionsScriptRpcClient:
      createRpcClient<OptionsScriptRemoteInterface>(server),
  };
  const services = setupBackgroundTestServices({
    webExtAPIs,
    db,
    getPublishableKey: () => "local-anon-key",
    getApiUrl: () => VIEWER_LOAD_API_URL,
    getFunctionsUrl: () => VIEWER_LOAD_API_URL,
    ...rpc,
  });
  const cloud = new TestCloudFunctionsService();
  services.cloudFunctions = cloud;
  vi.spyOn(services.auth, "getCurrentUser").mockResolvedValue({
    uid: "me",
    isAnonymous: false,
    email: null,
    displayName: null,
    photoURL: null,
    created_at: null,
  });
  const pageInteractions = createPageInteractionsBackground({
    webExtAPIs,
    services,
    storage: setupStorage({ database: createDatabaseService(db) }),
    annotationBackups: new GlobalUIStorage({
      storage: webExtAPIs.storage.local,
      locks: navigator.locks,
    }),
    ...rpc,
  });
  const unregister = createRpcServer(server, { pageInteractions });
  onTestFinished(async () => {
    unregister();
    client.destroy();
    server.destroy();
    await pageInteractions.cleanup();
    vi.unstubAllGlobals();
  });
  return {
    cloud,
    connections,
    rpcClient: createRpcClient<{
      pageInteractions: PageInteractionsBackgroundRemoteInterface;
    }>(client),
  };
}

/** Everything is real but the replies of the server and the error reports. */
export async function setupViewerDocumentLoadTest({
  entity,
  ...inputs
}: Partial<ContentViewerPageInputs> & { entity?: ContentEntity }) {
  const page = createTestContentViewerInputs(inputs);
  const files = await openTestContentViewerFilesStorage();
  const { cloud, connections, rpcClient } = setupBackground();
  const requests: string[] = [];
  const signals = new Map<string, AbortSignal | undefined>();
  const answers = {
    content: async (): Promise<ContentEntity[]> => (entity ? [entity] : []),
    sourceUrl: async (): Promise<{ sourceUrl: string | null }> => ({
      sourceUrl: null,
    }),
    download: async () => new Response(VIEWER_LOAD_PDF_BYTES),
  };
  const reply = (name: string, answer: () => Promise<unknown>) =>
    cloud.setMockResponse(name, (_input: unknown, options?: RequestInit) => {
      requests.push(name);
      signals.set(name, options?.signal ?? undefined);
      return answer();
    });
  reply("get-content-entities", () => answers.content());
  reply("get-pdf-viewer-source", () => answers.sourceUrl());
  const { context } = page.initialInputs;
  Object.assign(context, { storage: { contentViewerFiles: files.storage } });
  Object.assign(context.bgModules, {
    pageInteractions: rpcClient.pageInteractions,
  });
  Object.assign(context.globalLogic, {
    reader: {
      findSavedPdfInLibrary: (input: {
        fingerprint: string;
        sourceUrl: string;
      }) => findSavedPdfInLibrary(rpcClient.pageInteractions, input),
    },
  });
  Object.assign(context.services, {
    runtimeConfig: createAppRuntimeConfig(),
    crypto: new CryptoService(globalThis.crypto),
    pdfSource: new PdfSourceService({
      fetch: () => answers.download(),
      functionsUrl: VIEWER_LOAD_API_URL,
      apiUrl: VIEWER_LOAD_API_URL,
    }),
  });
  const logic = new ContentViewerPageLogic({
    initialInputs: page.initialInputs,
  });
  onTestFinished(() => logic.cleanup());
  const whenLoaded = () =>
    vi.waitFor(() => expect(logic.state.loadState).not.toBe("running"));
  const whenRequested = (name: string) =>
    vi.waitFor(() => expect(requests).toContain(name));
  return {
    ...page,
    answers,
    connections,
    files,
    logic,
    requests,
    signals,
    whenLoaded,
    whenRequested,
  };
}
