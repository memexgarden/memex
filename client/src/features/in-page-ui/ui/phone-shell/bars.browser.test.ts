import type { Locator } from "playwright";
import { expect, it } from "vitest";
import { setupBrowserPage } from "../error-box/test-browser-page";

declare const showBars: (buttonCount: number) => void;

const PHONE = { width: 390, height: 844, isPhone: true };
const SIDE_PADDING = 12;
const GAP = 8;
const SMALLEST_SEARCH = 176;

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
  import { EllipsisIcon } from "@/features/icons/ui";
  import { MobileSearchBox } from "@/features/search/ui/mobile-search-box";
  import { PhoneShellBars } from "./bars";

  const ids = ["savePage", "ask", "notes", "tags"];
  const action = (label) => ({ icon: EllipsisIcon, label, onClick() {} });
  globalThis.showBars = (count) => {
    const shown = ids.slice(-count);
    const { app } = createPublicFrontendApp({
      runtimeConfig: createAppRuntimeConfig(),
      logger: new ConsoleLoggerService({ minLevel: "error" }),
    });
    flushSync(() => createRoot(document.getElementById("root")).render(
      h(FrontendAppProvider, { app }, h(PhoneShellBars, {
        adapter: { title: "Page", canGoBack: true, onBack() {}, actionIds: [...shown, "search"] },
        actionConfigs: Object.fromEntries([...shown, "search"].map((id) => [id, action(id)])),
        onToggleMenuSheet() {},
        searchControl: h(MobileSearchBox, {
          context: "reader", canSearchLibrary: true, mode: "page",
          portalContainer: document.body, onSelect() {}, onOpenSearch() {},
        }),
      }))));
  };
`,
});

async function openBars(buttonCount: number) {
  const page = await openPage(PHONE);
  await page.evaluate((count) => showBars(count), buttonCount);
  const footer = page.getByRole("navigation", { name: "Page actions" });
  const boxes = async () => {
    const parts = [
      ...(await footer
        .getByRole("group", { name: "Reader tools" })
        .getByRole("button")
        .all()),
      footer.getByRole("group", { name: "Search", exact: true }),
    ];
    return Promise.all(parts.map(async (part) => (await part.boundingBox())!));
  };
  /** How far each edge fade reaches: 0 when it does not show. */
  const fades = () =>
    footer.locator('[aria-hidden="true"].absolute').evaluateAll((edges) =>
      edges.map((edge) => ({
        width: edge.getBoundingClientRect().width,
        image: getComputedStyle(edge).backgroundImage,
      })),
    );
  const shownFades = async () =>
    (await fades()).map(({ width }) => (width > 0 ? "shown" : "hidden"));
  return { page, footer, boxes, fades, shownFades };
}

const gaps = (boxes: { x: number; width: number }[]) =>
  boxes
    .slice(1)
    .map((box, index) => box.x - boxes[index]!.x - boxes[index]!.width);

const swipeToEnd = (footer: Locator) =>
  footer.getByRole("group", { name: "Reader tools" }).evaluate((tools) => {
    let row: HTMLElement = tools.parentElement!;
    while (!/auto|scroll/.test(row.style.overflow)) {
      if (row.tagName === "NAV") return { distance: 0, scrollbar: 0 };
      row = row.parentElement!;
    }
    row.scrollLeft = row.scrollWidth;
    return {
      distance: row.scrollLeft,
      scrollbar: row.offsetHeight - row.clientHeight,
    };
  });

it("gives the search box all the room beside evenly spaced buttons, and nothing scrolls", async () => {
  const { footer, boxes, shownFades } = await openBars(3);
  const row = await boxes();
  expect(gaps(row)).toEqual([GAP, GAP, GAP]);
  expect(row[0]!.x).toBe(SIDE_PADDING);
  const search = row.at(-1)!;
  expect(search.x + search.width).toBe(PHONE.width - SIDE_PADDING);
  expect(search.width).toBeGreaterThan(SMALLEST_SEARCH);
  expect(await swipeToEnd(footer)).toEqual({ distance: 0, scrollbar: 0 });
  expect(await shownFades()).toEqual(["hidden", "hidden"]);
});

it("scrolls the whole row without a scrollbar when the search box gets too small", async () => {
  const { page, footer, boxes, fades, shownFades } = await openBars(4);
  const row = await boxes();
  expect(gaps(row)).toEqual([GAP, GAP, GAP, GAP]);
  const search = row.at(-1)!;
  expect(search.width).toBe(SMALLEST_SEARCH);
  const hidden = search.x + search.width - (PHONE.width - SIDE_PADDING);
  expect(hidden).toBeGreaterThan(0);
  expect(row[0]!.x).toBe(SIDE_PADDING);
  await expect.poll(shownFades).toEqual(["hidden", "shown"]);
  expect(await swipeToEnd(footer)).toEqual({ distance: hidden, scrollbar: 0 });
  await expect.poll(shownFades).toEqual(["shown", "hidden"]);

  // The fade ends in the colour of the website behind it.
  await page.evaluate(() =>
    document.documentElement.style.setProperty(
      "--memex-page-background",
      "rgb(1, 2, 3)",
    ),
  );
  expect((await fades())[0]!.image).toContain("rgb(1, 2, 3)");
});
