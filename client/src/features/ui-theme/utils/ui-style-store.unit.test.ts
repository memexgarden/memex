// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  UI_CHUNK_SHEETS_KEY,
  type UiChunkRules,
  type UiChunkSheet,
} from "./chunk-sheets";
import { TestConstructedSheet } from "./test-constructed-sheet";
import {
  FOUNDATION_STYLE_ATTRIBUTE,
  getUiStyleStore,
  type UiStyleStore,
} from "./ui-style-store";

// The places and rules are those that Tailwind gives for these class names.
const P_2 = "1 .p-2{padding:calc(var(--spacing) * 2)}";
const PX_4 = "2 .px-4{padding-inline:calc(var(--spacing) * 4)}";
const HOVER = "3 .hover\\:flex:hover{display:flex}";
const SPIN = "4 @keyframes spin{to{transform:rotate(360deg)}}";
const SHADOW = "--tw-shadow: 0 0 #0000;";
const DURATION = "--tw-duration: initial;";

const css = (placed: string) => placed.slice(placed.indexOf(" ") + 1);

function chunk(
  layers: Record<string, string[]>,
  { build = "one", properties = [] as string[] } = {},
): UiChunkRules {
  return {
    build,
    layers: Object.fromEntries(
      Object.entries(layers).map(([layer, rules]) => [layer, rules.join("\n")]),
    ),
    properties: properties.join("\n"),
  };
}

function createRoot(): ShadowRoot {
  const root = document.createElement("div").attachShadow({ mode: "open" });
  const foundation = document.createElement("style");
  foundation.setAttribute(FOUNDATION_STYLE_ATTRIBUTE, "true");
  root.append(foundation, document.createElement("main"));
  return root;
}

const readSheets = (root: ShadowRoot) =>
  root.adoptedStyleSheets as unknown as TestConstructedSheet[];

const key = Symbol.for(UI_CHUNK_SHEETS_KEY);
let store: UiStyleStore;

beforeEach(() => {
  vi.stubGlobal("CSSStyleSheet", TestConstructedSheet);
  Reflect.deleteProperty(globalThis, key);
  store = getUiStyleStore();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("holds a rule of many chunks once, in the order of the build", async () => {
  const root = createRoot();
  store.push(chunk({ "utilities-base": [PX_4] }));
  store.attach(root);
  // A chunk that comes later brings the rule that comes earlier in the build.
  store.push(chunk({ "utilities-base": [P_2, PX_4], utilities: [HOVER] }));
  store.push(chunk({ "utilities-base": [P_2], "": [SPIN] }));
  await Promise.resolve();

  const [sheet, ...others] = readSheets(root);
  expect(others).toEqual([]);
  expect(sheet.readLayer("utilities-base")).toEqual([css(P_2), css(PX_4)]);
  expect(sheet.readLayer("utilities")).toEqual([css(HOVER)]);
  expect(sheet.cssRules.at(-1)?.text).toBe(css(SPIN));
  expect(sheet.replaceCount).toBe(1);
});

it("shares one sheet between the roots and adds late chunks to all", async () => {
  const first = createRoot();
  const second = createRoot();
  store.attach(first);
  store.push(chunk({ "utilities-base": [P_2] }));
  store.attach(second);
  store.push(chunk({ utilities: [HOVER] }));
  await Promise.resolve();
  const later = createRoot();
  store.attach(later);

  const [sheet] = readSheets(first);
  for (const root of [first, second, later]) {
    expect(readSheets(root)).toEqual([sheet]);
    expect(root.querySelectorAll("style")).toHaveLength(1);
  }
  expect(sheet.readLayer("utilities-base")).toEqual([css(P_2)]);
  expect(sheet.readLayer("utilities")).toEqual([css(HOVER)]);
});

it("keeps the sheets that a root has already adopted", () => {
  const root = createRoot();
  const own = new CSSStyleSheet();
  root.adoptedStyleSheets = [own];
  store.push(chunk({ "utilities-base": [P_2] }));
  store.attach(root);

  expect(root.adoptedStyleSheets).toHaveLength(2);
  expect(root.adoptedStyleSheets[0]).toBe(own);
});

it("sets the initial values of all properties in one rule", async () => {
  const root = createRoot();
  store.push(chunk({ utilities: [HOVER] }, { properties: [SHADOW] }));
  store.attach(root);
  store.push(
    chunk({ "utilities-base": [P_2] }, { properties: [SHADOW, DURATION] }),
  );
  await Promise.resolve();

  const rules = readSheets(root)[0].readLayer("properties");
  expect(rules).toEqual([
    `*, ::before, ::after, ::backdrop { ${SHADOW} ${DURATION} }`,
  ]);
});

it("keeps the order when the browser leaves out a rule", async () => {
  const root = createRoot();
  store.push(
    chunk({ "utilities-base": ["0 .old:unknown{display:flex}", PX_4] }),
  );
  store.attach(root);
  store.push(chunk({ "utilities-base": [P_2] }));
  await Promise.resolve();

  expect(readSheets(root)[0].readLayer("utilities-base")).toEqual([
    css(P_2),
    css(PX_4),
  ]);
});

it("lets a newer build on the page win over the older one", async () => {
  const root = createRoot();
  store.push(chunk({ "utilities-base": [PX_4] }));
  store.attach(root);
  store.push(chunk({ "utilities-base": [P_2] }, { build: "two" }));
  await Promise.resolve();

  const sheets = readSheets(root);
  expect(sheets.map((sheet) => sheet.readLayer("utilities-base"))).toEqual([
    [css(PX_4)],
    [css(P_2)],
  ]);
});

it("takes the chunks from before the store, and has one store for a page", () => {
  const queue: UiChunkSheet[] = [chunk({ "utilities-base": [P_2] })];
  Reflect.set(globalThis, key, queue);
  const root = createRoot();
  getUiStyleStore().attach(root);

  expect(readSheets(root)[0].readLayer("utilities-base")).toEqual([css(P_2)]);
  expect(getUiStyleStore()).toBe(getUiStyleStore());
});

it.each([
  ["in Obsidian", () => vi.stubEnv("VITE_IS_OBSIDIAN", "true")],
  [
    "without constructed sheets",
    () => vi.stubGlobal("CSSStyleSheet", undefined),
  ],
])("writes one style element for a build %s", async (_name, prepare) => {
  prepare();
  const root = createRoot();
  store.push(chunk({ "utilities-base": [PX_4] }, { properties: [SHADOW] }));
  store.attach(root);
  store.push(chunk({ "utilities-base": [P_2, PX_4] }));
  await Promise.resolve();
  const later = createRoot();
  store.attach(later);

  for (const { adoptedStyleSheets, children } of [root, later]) {
    expect(adoptedStyleSheets ?? []).toHaveLength(0);
    expect([...children].map(({ tagName }) => tagName)).toEqual([
      "STYLE",
      "STYLE",
      "MAIN",
    ]);
    expect(children[1].textContent).toBe(
      `@layer properties{*, ::before, ::after, ::backdrop { ${SHADOW} }}` +
        `@layer utilities-base{${css(P_2)}${css(PX_4)}}`,
    );
  }
});

it("links the stylesheets of a document build in their order", () => {
  const page = document.implementation.createHTMLDocument();
  const root = createRoot();
  store.push({ href: "data:text/css,a%7B%7D" });
  store.attach(page);
  store.attach(root);
  store.push({ href: "data:text/css,b%7B%7D" });

  for (const parent of [page.head, root]) {
    expect(
      [...parent.querySelectorAll("link")].map(({ href }) => href),
    ).toEqual(["data:text/css,a%7B%7D", "data:text/css,b%7B%7D"]);
  }
  expect(root.lastElementChild?.tagName).toBe("MAIN");
});

it("holds a root only until the page removes it", async () => {
  const freed = new Set<object>();
  // The garbage collector does not run on request, so this ref forgets.
  vi.stubGlobal(
    "WeakRef",
    class<T extends object> {
      constructor(private readonly target: T) {}
      deref = () => (freed.has(this.target) ? undefined : this.target);
    },
  );
  const removed = createRoot();
  const kept = createRoot();
  store.push(chunk({ "utilities-base": [P_2] }));
  store.attach(removed);
  store.attach(kept);
  freed.add(removed);
  store.push(chunk({ "utilities-base": [PX_4] }, { build: "two" }));
  await Promise.resolve();

  expect(readSheets(removed)).toHaveLength(1);
  expect(readSheets(kept)).toHaveLength(2);
});
