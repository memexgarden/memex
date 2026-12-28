import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { build } from "esbuild";
import { chromium, type Locator } from "playwright";
import { expect, onTestFinished, test } from "vitest";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";

// A short note, as reference search shows it: the card has a maximum height.
const PAGE = `
  import { createElement as h } from "react";
  import { createRoot } from "react-dom/client";
  import { FrontendAppProvider } from "@/features/core/ui/frontend-app-context";
  import { ThemeProvider } from "@/features/ui-theme/ui/provider";
  import { ExtUIContext } from "@/features/core/live/ui/context-provider";
  import { createAppUICapabilities } from "@/features/core/live/ui/app-ui-capabilities";
  import { createSearchLogicHarness } from "../search-container/test-search-logic";
  import { UniversalResultCard } from "./index";
  import { SearchResultDetailsProvider } from "./search-result-details";

  const id = window.noteId;
  const note = {
    id,
    type: "annotation",
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Read the section on trails again" }] }] },
    created_at: 1765972800000,
    updated_at: 1765972800000,
  };
  // The real search shows the note. It asks the test for the replies, which
  // reads them with the real background and database.
  const { logic } = await createSearchLogicHarness({
    pages: [{ results: [note] }],
    answers: {
      "search.enrichSearchResultsRelatedContent": {
        annotationEntities: [],
        extraEntities: [],
        referencedEntities: [],
        referencesByContentEntityId: {},
      },
      "search.loadSearchResultNotePresence": window.loadNotePresence,
    },
  });
  void logic.initialize();
  const runtime = {
    services: {},
    bgModules: {},
    globalState: { contentEntities: {}, referencesByContentEntityId: {} },
    uiCapabilities: createAppUICapabilities(),
  };
  createRoot(document.querySelector("#root")).render(
    h(FrontendAppProvider, { app: { services: { logger: console } } },
      h(ThemeProvider, { theme: "light" },
        h(ExtUIContext.Provider, { value: runtime },
          h(SearchResultDetailsProvider, { store: logic, contentId: id },
            h(UniversalResultCard, {
              entity: note,
              contentEntitiesById: {},
              referencesByContentEntityId: {},
              viewMode: "grid",
              maxExpandedHeight: "80vh",
              onClick: () => {},
              actions: { openNotes: () => {} },
            }))))));
`;

const VITEST_IMPORT = `<script type="importmap">{"imports":{"vitest":"data:text/javascript,export const onTestFinished = () => {}, vi = {}"}}</script>`;

/** A signed-in app whose database has a note with a reply. */
async function seedNoteWithReply() {
  const { sql, firstUser, bgModules } = await setupSharedReadApp();
  const { rows } = await sql.query<{ id: string }>(
    `insert into public.content_entities(user_id,type,metadata)
     values ($1,'annotation',$2),($1,'annotation',$2) returning id`,
    [firstUser.id, JSON.stringify({ content: { type: "doc", content: [] } })],
  );
  const [noteId, replyId] = rows.map((row) => row.id);
  await sql.query(
    "insert into public.user_content_entities(user_id,content_id) values ($1,$2),($1,$3)",
    [firstUser.id, noteId, replyId],
  );
  await sql.query(
    `insert into public.content_entities_relationships(source_id,target_id,relationship_type)
     values ($1,$2,'reply')`,
    [replyId, noteId],
  );
  return { noteId, search: bgModules.search };
}

async function openNote(width: number) {
  const { noteId, search } = await seedNoteWithReply();
  const src = new URL("../../../../", import.meta.url).pathname;
  const bundle = await build({
    stdin: { resolveDir: import.meta.dirname, contents: PAGE },
    tsconfig: `${src}../tsconfig.json`,
    define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
    loader: { ".css": "empty", ".svg": "dataurl" },
    jsx: "automatic",
    bundle: true,
    format: "esm",
    // The search harness imports it for helpers that this page does not use.
    // VITEST_IMPORT stands in for it.
    external: ["vitest"],
    write: false,
    logLevel: "error",
  });
  const styles = await compile(
    `@import "./theme.css"; @import "./components/result-card-frame/result-card-content.css";`,
    { base: `${src}features/core/ui/`, onDependency: () => {} },
  );
  const classNames = new Scanner({
    sources: ["core/ui", "search/ui"].map((folder) => ({
      base: `${src}features/${folder}`,
      pattern: "**/*",
      negated: false,
    })),
  }).scan();
  const browser = await chromium.launch({
    channel: process.env.GITHUB_ACTIONS === "true" ? "chrome" : undefined,
  });
  onTestFinished(() => browser.close());
  const page = await browser.newPage({
    viewport: { width, height: 600 },
    timezoneId: "UTC",
  });
  const reply = Promise.withResolvers<void>();
  await page.exposeFunction(
    "loadNotePresence",
    async (
      params: Parameters<typeof search.loadSearchResultNotePresence>[0],
    ) => {
      await reply.promise;
      return search.loadSearchResultNotePresence(params);
    },
  );
  await page.addInitScript(
    (id) => Object.assign(window, { noteId: id }),
    noteId,
  );
  // The search keeps settings in localStorage, which needs an address.
  await page.route("http://localhost/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>${VITEST_IMPORT}<style>${styles.build(classNames)}</style><div id="root" style="width: 360px; padding: 20px"></div>`,
    }),
  );
  await page.goto("http://localhost/");
  await page.addScriptTag({
    type: "module",
    content: bundle.outputFiles[0].text,
  });
  return { page, receiveReply: reply.resolve };
}

/** Whether a press on the middle of the element reaches it. */
const takesPress = (element: Locator) =>
  element.evaluate((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return node.contains(
      document.elementFromPoint(x + width / 2, y + height / 2),
    );
  });

test.each([{ width: 420 }, { width: 1024 }])(
  "a note with a maximum height gets a row for its controls when a reply arrives, $width px wide",
  async ({ width }) => {
    const { page, receiveReply } = await openNote(width);
    const note = page.getByRole("article");
    const actions = note.getByRole("button", { name: /actions/i });
    await note.hover();
    await actions.waitFor();
    const text = (await note.getByText(/^Read the section/).boundingBox())!;
    const withoutReply = (await note.boundingBox())!;
    expect(await takesPress(actions)).toBe(true);
    const button = await actions.elementHandle();

    receiveReply();
    const replies = note.getByRole("button", { name: "Show replies" });
    await replies.waitFor();

    const withReply = (await note.boundingBox())!;
    const repliesBox = (await replies.boundingBox())!;
    expect(withReply.height).toBeGreaterThan(withoutReply.height);
    expect(repliesBox.y).toBeGreaterThanOrEqual(text.y + text.height);
    expect(repliesBox.y + repliesBox.height).toBeLessThanOrEqual(
      withReply.y + withReply.height,
    );
    const date = (await note.getByText("Dec 17, 2025").boundingBox())!;
    const middle = (box: { y: number; height: number }) =>
      box.y + box.height / 2;
    expect(Math.abs(middle(date) - middle(repliesBox))).toBeLessThanOrEqual(2);
    expect(await takesPress(replies)).toBe(true);
    expect(await takesPress(actions)).toBe(true);
    // An open menu is anchored to this button.
    expect(
      await actions.evaluate((node, before) => node === before, button),
    ).toBe(true);
  },
  60_000,
);
