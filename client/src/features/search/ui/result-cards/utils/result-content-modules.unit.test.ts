import { expect, it } from "vitest";
import {
  lazyContentTypeBodies,
  lazyMarkdownParser,
  lazyMemexStaticContent,
} from "@/features/core/live/ui/lazy-ui-modules";
import { getMarkdownTokens } from "./markdown-lexer";
import { getResultContentModules } from "./result-content-modules";

it.each([
  {
    results: [{ type: "web" }, { type: "facebook" }],
    modules: [lazyContentTypeBodies],
  },
  {
    results: [{ type: "selector", quote: "a | b" }, { type: "annotation" }],
    modules: [lazyMemexStaticContent],
  },
  {
    results: [{ type: "twitter" }, { type: "reddit" }],
    modules: [lazyContentTypeBodies, lazyMarkdownParser],
  },
  {
    results: [{ type: "selector", quote: "a | b\n--- | :-:\n1 | 2" }],
    modules: [lazyMemexStaticContent, lazyMarkdownParser],
  },
])("names the renderers of $results", ({ results, modules }) => {
  expect(getResultContentModules(results)).toEqual(modules);
});

it("has no tokens until the parser is loaded", async () => {
  expect(getMarkdownTokens("**bold**")).toBeNull();
  await lazyMarkdownParser.load();
  expect(getMarkdownTokens("**bold**")?.[0]?.type).toBe("paragraph");
});
