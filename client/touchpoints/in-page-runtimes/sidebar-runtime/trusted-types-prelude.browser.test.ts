import { expect, it } from "vitest";
import { setupBrowserPage } from "@/features/in-page-ui/ui/error-box/test-browser-page";

declare const startPage: () => Promise<void>;
declare const showError: (message: string) => void;
declare const violations: string[];

const FAILURE = "Could not save content";

// The real prelude, phone bars and page tools. The page asks for Trusted Types
// after its own test script started, as a strict site does with the app script.
const PAGE = `
  import "./trusted-types-prelude";
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
  import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
  import { createPublicFrontendApp } from "@/features/core/live/create-public-frontend-app";
  import { FrontendAppProvider } from "@/features/core/ui/frontend-app-context";
  import { CallbackErrorHandlingService } from "@/features/error-handling/services/callback-error-handling-service";
  import { DirectRpcTransport } from "@/features/web-extension-rpc/utils/transports/direct";
  import { createContainerInShadowRoot } from "@/features/in-page-ui/ui/shadow-dom-container";
  import { createMount } from "@/features/in-page-ui/ui/shadow-dom-mount";
  import { mountPageHelperTools } from "../page-helper/mount-page-tools";
  import { SidebarRuntimeCoreShell } from "./core-shell";
  import { mobileBarsContainerCss, mobileMountCss } from "./runtime-globals";

  globalThis.violations = [];
  document.addEventListener("securitypolicyviolation", (event) =>
    violations.push(event.violatedDirective + " " + event.sample));
  const policy = document.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "require-trusted-types-for 'script'";
  document.head.append(policy);

  globalThis.startPage = async () => {
    const sidebar = { openSidebar() {} };
    const bars = createMount({
      hostElementId: "bars-host",
      containerElementId: "bars",
      hostElementCss: mobileMountCss,
      containerElementCss: mobileBarsContainerCss,
    });
    const { app } = createPublicFrontendApp({
      runtimeConfig: createAppRuntimeConfig(),
      logger: new ConsoleLoggerService({ minLevel: "error" }),
    });
    createRoot(bars.container).render(
      h(FrontendAppProvider, { app }, h(SidebarRuntimeCoreShell, { sidebar })));
    await mountPageHelperTools({
      transport: new DirectRpcTransport(),
      errorHandling: new CallbackErrorHandlingService({ report() {} }),
      pageHelperHost: {
        attachPageTools: () => () => {},
        firstStateApplied: Promise.resolve(),
        cleanup() {},
      },
      baseUrl: location.origin,
      tabId: 1,
      renderMode: "mobile-browser",
      sidebar,
      createMount: () => createContainerInShadowRoot({
        mount: bars,
        containerElementId: "page-tools",
        containerElementCss: mobileMountCss,
      }),
      removeMount: ({ container }) => container.remove(),
      isCurrent: () => true,
      unmountContentScript() {},
      onMount: (tools) => {
        globalThis.showError = (message) => tools.globalLogic.events.emitDetached({
          type: "showError", errorCategory: "red", message,
        });
      },
    });
  };
`;

const openPage = setupBrowserPage({
  contents: PAGE,
  resolveDir: import.meta.dirname,
});
const PHONE = { width: 390, height: 844, isPhone: true };

it("lets the page tools write HTML and load only the YouTube player script", async () => {
  const page = await openPage(PHONE);
  const result = await page.evaluate(async () => {
    const attempt = (run: () => unknown) => {
      try {
        run();
        return "allowed";
      } catch (error) {
        return (error as Error).name;
      }
    };
    const loadScript = (url: string) => () => {
      document.createElement("script").src = url;
    };
    return {
      html: attempt(() => {
        document.createElement("div").innerHTML = "<b>note</b>";
      }),
      parsedPage: attempt(() =>
        new DOMParser().parseFromString("<p>page</p>", "text/html"),
      ),
      player: attempt(loadScript("https://www.youtube.com/iframe_api")),
      otherScript: attempt(loadScript("https://example.com/a.js")),
      otherYoutubeHost: attempt(
        loadScript("https://www.youtube.com.example.com/iframe_api"),
      ),
      scriptText: attempt(() => {
        document.createElement("script").text = "1";
      }),
      // The browser allows eval in the test's own call, so a timer runs it.
      evaluated: await new Promise((resolve) =>
        setTimeout(() =>
          // oxlint-disable-next-line no-eval -- the page must refuse this call
          resolve(attempt(() => (0, eval)("1"))),
        ),
      ),
    };
  });
  expect(result).toEqual({
    html: "allowed",
    parsedPage: "allowed",
    player: "allowed",
    otherScript: "TypeError",
    otherYoutubeHost: "TypeError",
    scriptText: "TypeError",
    evaluated: "EvalError",
  });
}, 20_000);

it("starts the page tools on a strict site without a refused value", async () => {
  const page = await openPage(PHONE);
  await page.evaluate(() => startPage());
  await page
    .getByRole("region", { name: "Notifications" })
    .waitFor({ state: "attached" });
  await page.evaluate((message) => showError(message), FAILURE);
  await page.getByRole("dialog", { name: FAILURE }).waitFor();
  expect(await page.evaluate(() => violations)).toEqual([]);
}, 20_000);
