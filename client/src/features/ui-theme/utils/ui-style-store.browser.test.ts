import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ShadowRootRules } from "../../../../build-config/plugins/shadow-root-rules";
import { UtilitySheets } from "../../../../build-config/plugins/utility-sheets";
import { UI_CHUNK_SHEETS_KEY, type UiChunkSheet } from "./chunk-sheets";
import type { UiStyleStore } from "./ui-style-store";

declare const getUiStyleStore: () => UiStyleStore;

const BROWSER_START_TIMEOUT_MS = 120_000;
const URL = "https://styles.test/";
const FIRST = ["px-4", "sm:p-4", "shadow-sm", "hover:flex"];
/** Each of these stands before one of the first rules in the build. */
const LATE = ["p-2", "gap-2", "duration-200", "dark:text-xl", "animate-spin"];

let browser: Browser;
let script: string;
let first: UiChunkSheet;
let late: UiChunkSheet;

beforeAll(async () => {
  const sheets = new UtilitySheets();
  const rules = new ShadowRootRules().read(
    await sheets.buildSheet([...FIRST, ...LATE], "raw"),
  );
  first = rules.pick(await sheets.buildSheet(FIRST, "raw"))!;
  late = rules.pick(await sheets.buildSheet(LATE, "raw"))!;
  const bundle = await build({
    stdin: {
      contents: `import { getUiStyleStore } from "./ui-style-store";
        globalThis.getUiStyleStore = getUiStyleStore;`,
      resolveDir: import.meta.dirname,
    },
    define: { "import.meta.env.VITE_IS_OBSIDIAN": "false" },
    bundle: true,
    write: false,
  });
  script = bundle.outputFiles[0].text;
  browser = await chromium.launch({
    channel: process.env.GITHUB_ACTIONS === "true" ? "chrome" : undefined,
  });
}, BROWSER_START_TIMEOUT_MS);
afterAll(() => browser?.close());

it("gives late rules their place in the cascade of every root", async () => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 800 },
  });
  // The website allows no styles and only the script of the test.
  await context.route("**/*", (route) =>
    route.request().isNavigationRequest()
      ? route.fulfill({
          contentType: "text/html",
          headers: {
            "content-security-policy": "default-src 'none'; script-src 'self'",
          },
          body: `<!doctype html><script src="/store.js"></script>`,
        })
      : route.fulfill({ contentType: "text/javascript", body: script }),
  );
  const page = await context.newPage();
  await page.goto(URL);

  const styles = await page.evaluate(
    async ({ first, late, queueKey }) => {
      Reflect.set(globalThis, Symbol.for(queueKey), [first]);
      const store = getUiStyleStore();
      const roots = ["early", "dark"].map((name) => {
        const host = document.createElement("div");
        host.className = name;
        host.style.setProperty("--spacing", "4px");
        const root = host.attachShadow({ mode: "open" });
        root.innerHTML = `<div class="p-2 px-4 sm:p-4 shadow-sm dark:text-xl animate-spin"></div>`;
        document.body.append(host);
        return root;
      });
      store.attach(roots[0]);
      store.push(late);
      await Promise.resolve();
      store.attach(roots[1]);
      return {
        isShared:
          roots[0].adoptedStyleSheets[0] === roots[1].adoptedStyleSheets[0],
        sheetCounts: roots.map((root) => root.adoptedStyleSheets.length),
        roots: roots.map((root) => {
          const style = getComputedStyle(root.firstElementChild!);
          return {
            padding: style.padding,
            fontSize: style.fontSize,
            animation: style.animationName,
            ring: style.getPropertyValue("--tw-ring-shadow"),
          };
        }),
      };
    },
    { first, late, queueKey: UI_CHUNK_SHEETS_KEY },
  );
  await context.close();

  const look = {
    padding: "8px 16px",
    animation: "spin",
    ring: "0 0 #0000",
  };
  expect(styles).toEqual({
    isShared: true,
    sheetCounts: [1, 1],
    roots: [
      { ...look, fontSize: "16px" },
      { ...look, fontSize: "20px" },
    ],
  });
});
