import { expect, it } from "vitest";
import { setupBrowserPage } from "../error-box/test-browser-page";

declare const showReader: () => void;

const openPage = setupBrowserPage({
  resolveDir: import.meta.dirname,
  contents: `
  import { createElement as h } from "react";
  import { flushSync } from "react-dom";
  import { createRoot } from "react-dom/client";
  import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
  import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
  import { createPublicFrontendApp } from "@/features/core/live/create-public-frontend-app";
  import { FrontendAppProvider } from "@/features/core/ui/frontend-app-context";
  import { useLogic } from "@/features/core/logic/use-logic";
  import { MobileInPageUiLogic } from "./mobile-in-page-ui-logic";
  import { MobileSearchBar } from "./mobile-search-bar";

  function Reader() {
    const { logic, state } = useLogic({
      LogicClass: MobileInPageUiLogic,
      deps: { browserWindow: window },
      inputs: { postMobileBridgeMessage() {} },
    });
    return h(MobileSearchBar, {
      logic,
      state,
      children: h("button", { onClick: logic.openSearch }, "Open search"),
    });
  }

  globalThis.showReader = () => {
    const root = document.getElementById("root");
    root.style.paddingTop = "3000px";
    const { app } = createPublicFrontendApp({
      runtimeConfig: createAppRuntimeConfig(),
      logger: new ConsoleLoggerService({ minLevel: "error" }),
    });
    flushSync(() => createRoot(root).render(
      h(FrontendAppProvider, { app }, h(Reader)),
    ));
  };
`,
});

it("opens the page search without moving the page, and one tap on its X closes it", async () => {
  const page = await openPage({ width: 390, height: 844, isPhone: true });
  await page.evaluate(() => showReader());
  const open = page.getByRole("button", { name: "Open search" });
  // Playwright would scroll to the button before a real tap.
  await open.evaluate((button) => (button as HTMLButtonElement).click());
  const field = page.getByRole("searchbox", { name: "Search this page" });
  await expect
    .poll(() =>
      field.evaluate(
        (input) =>
          (input.getRootNode() as Document | ShadowRoot).activeElement ===
          input,
      ),
    )
    .toBe(true);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  await page.getByRole("button", { name: "Clear search" }).tap();
  await expect.poll(() => field.count()).toBe(0);
  await expect.poll(() => open.isVisible()).toBe(true);
});
