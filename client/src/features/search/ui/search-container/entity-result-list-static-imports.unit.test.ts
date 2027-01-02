import path from "node:path";
import { expect, it } from "vitest";
import {
  CLIENT,
  readModuleGraph,
} from "@/features/core/tests/test-module-graph";

const FEATURES = path.join(CLIENT, "src/features");
const SEARCH_UI = "src/features/search/ui/";

/** The parts of the search that a list of known entities does not show. */
const SEARCH_ONLY = [
  "search-container/index.tsx",
  "search-container/logic.ts",
  "search-container/search-logic-parts.ts",
  "search-container/search-streamed-search.ts",
  "search-container/filter-sidebar-slot.tsx",
  "search-container/dashboard-search-toolbar.tsx",
];

/** The card bodies of saved content. Notes and highlights have their own. */
const CONTENT_BODIES = [
  "book",
  "chat-thread",
  "image",
  "instagram",
  "linkedin",
  "linkedin-company",
  "pdf",
  "rumble",
  "social",
  "subreddit-profile",
  "substack-publication",
  "twitter-profile",
  "video",
  "video-text",
  "web",
  "youtube-channel",
].map((name) => `content-types/${name}.tsx`);

const readStaticImports = async (entry: string) => {
  const file = path.join(FEATURES, entry);
  return (await readModuleGraph(file)).readStaticImports(file);
};

const find = (files: Set<string>, parts: string[]) =>
  parts.filter((part) => files.has(SEARCH_UI + part));

const findCards = (files: Set<string>) =>
  [...files].filter(
    (file) =>
      file.startsWith(`${SEARCH_UI}search-container/`) ||
      file === `${SEARCH_UI}result-cards/index.tsx`,
  );

it("opens the notes without the search and the result cards", async () => {
  const files = await readStaticImports("notes-list/ui/index.tsx");
  expect(files.size).toBeGreaterThan(100);
  expect(findCards(files)).toEqual([]);
});

it("lists notes without the search around the list", async () => {
  const files = await readStaticImports(
    "search/ui/search-container/entity-result-list.tsx",
  );
  expect(files.size).toBeGreaterThan(100);
  expect(find(files, SEARCH_ONLY)).toEqual([]);
  expect(find(files, CONTENT_BODIES)).toEqual([]);
});

it("shows a note card without the bodies of saved content", async () => {
  const files = await readStaticImports("search/ui/result-cards/index.tsx");
  expect(files).toContain(`${SEARCH_UI}content-types/annotation.tsx`);
  expect(files).toContain(`${SEARCH_UI}content-types/selector.tsx`);
  expect(find(files, CONTENT_BODIES)).toEqual([]);
});

it("sees these parts in the search and in the module of the bodies", async () => {
  const search = await readStaticImports(
    "search/ui/search-container/index.tsx",
  );
  expect(find(search, SEARCH_ONLY)).toEqual(SEARCH_ONLY);
  const bodies = await readStaticImports(
    "search/ui/result-cards/content-type-bodies.ts",
  );
  expect(find(bodies, CONTENT_BODIES)).toEqual(CONTENT_BODIES);
});
