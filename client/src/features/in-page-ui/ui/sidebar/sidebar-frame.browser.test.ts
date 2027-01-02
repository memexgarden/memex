import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";

const BROWSER_START_TIMEOUT_MS = 120_000;
const ORIGIN = "https://sidebar.test";

let browser: Browser;
let script: string;
let css: string;

const PAGE = `
  import { createElement as h } from "react";
  import { flushSync } from "react-dom";
  import { createRoot } from "react-dom/client";
  import { createAppRuntimeConfig } from "@/features/core/live/create-app-runtime-config";
  import { createPublicFrontendApp } from "@/features/core/live/create-public-frontend-app";
  import { ConsoleLoggerService } from "@app/common/features/core/services/console-logger-service";
  import { ExtUIContext } from "@/features/core/live/ui/context-provider";
  import { FrontendAppProvider } from "@/features/core/ui/frontend-app-context";
  import { SidebarFrame } from "./sidebar-frame";

  const { app } = createPublicFrontendApp({
    runtimeConfig: createAppRuntimeConfig(),
    logger: new ConsoleLoggerService({ minLevel: "error" }),
  });
  const uiCapabilities = { selfHosting: { ServerUpdateNotice: () => null } };
  const root = createRoot(document.querySelector("#root"));
  globalThis.showSidebar = (props) => flushSync(() => root.render(
    h(FrontendAppProvider, { app },
      h(ExtUIContext.Provider, { value: { uiCapabilities, bgModules: {} } },
        h("button", null, "Before"),
        h(SidebarFrame, { width: 410, minWidth: 410, ...props },
          h("button", null, "Show notes")),
        h("button", null, "After")))));
`;

const PHONE = {
  useMobileActionBarLayout: true,
  useMobileOverlaySidebarLayout: true,
};

beforeAll(async () => {
  const bundle = await build({
    stdin: { resolveDir: import.meta.dirname, contents: PAGE },
    tsconfig: new URL("../../../../../tsconfig.json", import.meta.url).pathname,
    define: {
      "import.meta.env": JSON.stringify({
        VITE_MEMEX_PUBLIC_ORIGIN: ORIGIN,
        VITE_MEMEX_PUBLISHABLE_KEY: "offline",
      }),
      "process.env.NODE_ENV": '"production"',
      "process.env": "{}",
    },
    loader: { ".css": "empty", ".svg": "text", ".png": "empty" },
    jsx: "automatic",
    bundle: true,
    minify: true,
    write: false,
    logLevel: "error",
  });
  script = bundle.outputFiles[0].text;
  const styles = await compile(`@import "./theme.css";`, {
    base: new URL("../../../core/ui/", import.meta.url).pathname,
    onDependency: () => {},
  });
  css = styles.build(
    new Scanner({
      sources: [
        { base: import.meta.dirname, pattern: "sidebar-*.tsx", negated: false },
        { base: import.meta.dirname, pattern: "sidebar-*.ts", negated: false },
      ],
    }).scan(),
  );
  browser = await chromium.launch({
    channel: process.env.GITHUB_ACTIONS === "true" ? "chrome" : undefined,
  });
}, BROWSER_START_TIMEOUT_MS);
afterAll(() => browser?.close());

it.each([
  { sidebar: "closed phone", props: PHONE, stops: [] },
  {
    sidebar: "open phone",
    props: { ...PHONE, isSidebarOpen: true },
    stops: ["Show notes"],
  },
  {
    sidebar: "phone rail beside the page",
    props: { ...PHONE, shouldShowMobileActionBarRail: true },
    stops: ["Show notes"],
  },
  { sidebar: "closed docked", props: {}, stops: [] },
])("Tab reaches $stops in the $sidebar sidebar", async ({ props, stops }) => {
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.route("**/*", (route) =>
    route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }),
  );
  await page.goto(ORIGIN);
  await page.addScriptTag({ content: script });
  await page.evaluate(
    (frame) => Reflect.get(globalThis, "showSidebar")(frame),
    props,
  );
  await page.getByText("Before", { exact: true }).focus();
  const reached: string[] = [];
  while (reached.at(-1) !== "After" && reached.length < 5) {
    await page.keyboard.press("Tab");
    reached.push(await page.locator(":focus").innerText());
  }
  expect(reached).toEqual([...stops, "After"]);
});

const WINDOW = { width: 1000, height: 700 };
const OPEN = { canSlide: true, isSidebarOpen: true };
const CLOSED = { canSlide: true, isSidebarOpen: false };
const OPEN_LEFT = WINDOW.width - 410;

async function openSlidePage(reducedMotion?: "reduce") {
  const page = await browser.newPage({ viewport: WINDOW, reducedMotion });
  onTestFinished(() => page.close());
  await page.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><style>${css}</style><div id="root"></div>`,
    }),
  );
  await page.goto(ORIGIN);
  await page.addScriptTag({ content: script });
  return page;
}

/** Renders the sidebar, holds every transition and tells where its column starts and ends. */
const show = (page: Page, props: object) =>
  page.evaluate((frame) => {
    Reflect.get(globalThis, "showSidebar")(frame);
    const column = document.querySelector("[data-sidebar-layout] > div")!;
    const left = () => Math.round(column.getBoundingClientRect().left);
    for (const animation of document.getAnimations()) animation.pause();
    const [slide] = column.getAnimations();
    if (!slide) return { slides: false, from: left(), to: left() };
    slide.currentTime = 0;
    const from = left();
    slide.currentTime = 199.99;
    const to = left();
    slide.currentTime = 100;
    return { slides: from !== to, from, to };
  }, props);

const finishSlide = (page: Page) =>
  page.evaluate(async () => {
    for (const animation of document.getAnimations()) animation.finish();
    await new Promise(requestAnimationFrame);
  });

const frameOpacity = (page: Page) =>
  page
    .locator("[data-sidebar-layout]")
    .evaluate((frame) => getComputedStyle(frame).opacity);

it("slides in on the first opening, out on close and in again", async () => {
  const page = await openSlidePage();
  const slideIn = { slides: true, from: WINDOW.width, to: OPEN_LEFT };

  expect(await show(page, OPEN)).toEqual(slideIn);
  await finishSlide(page);
  expect(await show(page, CLOSED)).toEqual({
    slides: true,
    from: OPEN_LEFT,
    to: WINDOW.width,
  });
  expect(await frameOpacity(page)).toBe("1");
  await finishSlide(page);
  expect(await frameOpacity(page)).toBe("0");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    WINDOW.width,
  );
  expect(
    await page.evaluate(
      () =>
        document
          .elementFromPoint(innerWidth - 20, 20)
          ?.closest("[data-sidebar-layout]") ?? null,
    ),
  ).toBeNull();
  expect(await show(page, OPEN)).toEqual(slideIn);
});

it("turns around in the middle of a slide", async () => {
  const page = await openSlidePage();
  await show(page, CLOSED);
  await show(page, OPEN);

  const closing = await show(page, CLOSED);
  expect(closing.from).toBeGreaterThan(OPEN_LEFT);
  expect(closing.from).toBeLessThan(WINDOW.width);
  await finishSlide(page);
  expect(await frameOpacity(page)).toBe("0");
});

it("keeps its place when the focus moves into it as the slide starts", async () => {
  const page = await openSlidePage();
  await show(page, OPEN);
  await page.getByText("Show notes").evaluate((button) => {
    for (const animation of document.getAnimations()) animation.currentTime = 0;
    button.focus();
  });

  expect(await page.locator(":focus").innerText()).toBe("Show notes");
  expect(
    await page
      .locator("[data-sidebar-layout]")
      .evaluate((frame) => frame.scrollLeft),
  ).toBe(0);
});

it("fades the floating panel in on the first opening and out on close", async () => {
  const page = await openSlidePage();
  const panel = page.locator("[data-sidebar-layout='floating']");
  const content = page.getByText("Show notes");
  /** Its opacity at the start and in the middle of the fade. */
  const fade = async (props: object) => {
    await show(page, { ...props, isFloating: true });
    return panel.evaluate((element) => {
      const read = (time: number) => {
        for (const animation of element.getAnimations())
          animation.currentTime = time;
        return Number(getComputedStyle(element).opacity);
      };
      return { start: read(0), middle: read(75) };
    });
  };

  const opening = await fade(OPEN);
  expect(opening.start).toBe(0);
  expect(opening.middle).toBeGreaterThan(0);
  await finishSlide(page);

  const closing = await fade({ ...CLOSED, isLeaving: true });
  expect(closing.start).toBe(1);
  expect(closing.middle).toBeGreaterThan(0);
  expect(await content.isVisible()).toBe(true);
  await finishSlide(page);

  await show(page, { ...CLOSED, isFloating: true });
  expect(await panel.isVisible()).toBe(false);
});

it("slides in docked after the floating panel closed", async () => {
  const page = await openSlidePage();
  await show(page, { ...OPEN, isFloating: true });
  await show(page, { ...CLOSED, isFloating: true });
  await finishSlide(page);

  expect(await show(page, OPEN)).toEqual({
    slides: true,
    from: WINDOW.width,
    to: OPEN_LEFT,
  });
});

it.each([
  { change: "a closed sidebar mounts", before: null, after: CLOSED },
  {
    change: "the page comes with the sidebar",
    before: null,
    after: { ...OPEN, isOpenFromStart: true },
  },
  { change: "the width changes", before: OPEN, after: { ...OPEN, width: 600 } },
  {
    change: "the open sidebar starts to float",
    before: OPEN,
    after: { ...OPEN, isFloating: true },
  },
  {
    change: "the floating panel docks",
    before: { ...OPEN, isFloating: true },
    after: OPEN,
  },
  {
    change: "a layout without the slide closes",
    before: { isSidebarOpen: true },
    after: { isSidebarOpen: false },
  },
])("does not slide when $change", async ({ before, after }) => {
  const page = await openSlidePage();
  if (before) {
    await show(page, before);
    await finishSlide(page);
  }

  expect((await show(page, after)).slides).toBe(false);
});

it("opens and closes at once with reduced motion", async () => {
  const page = await openSlidePage("reduce");

  expect(await show(page, OPEN)).toEqual({
    slides: false,
    from: OPEN_LEFT,
    to: OPEN_LEFT,
  });
  expect((await show(page, CLOSED)).slides).toBe(false);
  expect(await frameOpacity(page)).toBe("0");
});
