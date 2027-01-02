import { MOBILE_SELECTION_TOOLBAR_MESSAGE_TYPE } from "@app/common/features/mobile-browser/types";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Browser, WebApp } from "@e2e-dev/web";
import type { SavedPage, TestAccount } from "../../fixtures.ts";
import { requireOk, userHeaders } from "../../fixtures-backend.ts";
import { PHONE_VIEWPORT } from "../../page-objects/phone-dashboard-page-object.ts";

export {
  disconnectMobileWebViews,
  waitForSidebarDownloads,
} from "./connectivity.ts";

const TABLET_VIEWPORT = { width: 1280, height: 900 };

export async function openMobileWebViews(
  app: WebApp,
  browser: Browser,
  saved: SavedPage,
  destination?: string,
  deviceType: "phone" | "tablet" = "phone",
) {
  await browser.setViewport(
    deviceType === "tablet" ? TABLET_VIEWPORT : PHONE_VIEWPORT,
  );
  await app.open("/dashboard?mobilePreview=1");
  const origin = new URL(app.baseUrl).origin;
  const urls = destination ? [saved.url, destination] : [saved.url];
  if (
    urls.some(
      (url) =>
        new URL(url).protocol !== "https:" || new URL(url).origin === origin,
    )
  ) {
    throw new Error(
      "The website WebView requires a separate public HTTPS origin",
    );
  }
  await browser.addInitScript(
    ({
      origin,
      urls,
      deviceType,
      toolbarEvent,
    }: {
      origin: string;
      urls: string[];
      deviceType: string;
      toolbarEvent: string;
    }) => {
      if (window === top || parent !== top) return;
      const article = urls.includes(location.href);
      if (
        !article &&
        (location.origin !== origin || location.pathname !== "/mobile-sidebar/")
      )
        return;
      const { port1, port2 } = new MessageChannel();
      window.addEventListener(toolbarEvent, ({ detail }: CustomEventInit) =>
        port1.postMessage(
          JSON.stringify({
            type: toolbarEvent,
            documentId: location.href,
            enabled: detail,
          }),
        ),
      );
      Object.assign(window, {
        ReactNativeWebView: {
          postMessage: (data: string) => port1.postMessage(data),
        },
        __memexHostEnvironment: {
          presentation: "touch",
          deviceType,
          capabilities: {
            nativeShell: true,
            nativeBrowser: true,
            nativeKeyboardAvoidance: true,
            nativeOAuth: false,
            nativePurchases: false,
            nativeRestorePurchases: false,
            nativeShare: false,
          },
        },
      });
      port1.onmessage = async ({ data }) => {
        if (data.event) {
          window.dispatchEvent(
            new CustomEvent(data.event, { detail: data.detail }),
          );
          return;
        }
        if (!article) return;
        if (document.readyState === "loading") {
          await new Promise((resolve) =>
            document.addEventListener("DOMContentLoaded", resolve, {
              once: true,
            }),
          );
        }
        if (data.runtimeVersion)
          Object.assign(window, {
            __memexSidebarRuntimeConfig: {
              runtimeVersion: data.runtimeVersion,
              supportsLibrarySearch: true,
              savedUrl: location.href === urls[0] ? urls[0] : undefined,
            },
          });
        const registry = Reflect.get(window, "__memexSidebarChunks");
        if (data.error) return registry.failRequest(data.requestId, data.error);
        const script = document.createElement("script");
        script.textContent = data.source;
        document.documentElement.append(script);
        script.remove();
        if (data.requestId) {
          registry.completeRequest(data.requestId);
          requestAnimationFrame(() => port1.postMessage("chunks-injected"));
        }
      };
      parent.postMessage(
        { type: "connect-webview", url: location.href },
        origin,
        [port2],
      );
    },
    {
      origin,
      urls,
      deviceType,
      toolbarEvent: MOBILE_SELECTION_TOOLBAR_MESSAGE_TYPE,
    },
  );
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("./host.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "mobileHost",
    platform: "browser",
  });
  const mount = () =>
    browser.evaluate(
      async ({ source, page, urls }) => {
        const script = document.createElement("script");
        script.textContent = source;
        document.head.append(script);
        script.remove();
        const host: typeof import("./host.ts") = Reflect.get(
          window,
          "mobileHost",
        );
        await host.open(page, urls);
        return true;
      },
      {
        source: bundle.outputFiles[0].text,
        urls,
        page: { url: saved.url, title: saved.title },
      },
    );
  await mount();
  return async function reopen() {
    await browser.reload();
    await mount();
  };
}

export async function addMobileHighlight(
  account: TestAccount,
  page: SavedPage,
  text: string,
) {
  await requireOk("/api/v1/functions/add-note-to-content", {
    method: "POST",
    headers: await userHeaders(account),
    body: JSON.stringify({
      content_id: page.id,
      note: [{ type: "text_selector", text }],
    }),
    operation: "Save a highlight for the mobile reader",
  });
}
