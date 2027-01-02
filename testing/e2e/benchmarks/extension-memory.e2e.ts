import { writeFile } from "node:fs/promises";
import type { Browser } from "@e2e-dev/web";
import { expect } from "e2e";
import { test } from "../extension/fixtures.ts";
import {
  MeasuredTab,
  readBackgroundHeap,
  type TabMemory,
} from "../extension/tab-memory.ts";
import { ExtensionSidebarPageObject } from "../page-objects/extension-sidebar-page-object.ts";
import { ExtensionYoutubePageObject } from "../page-objects/extension-youtube-page-object.ts";

// The memory of Memex in one tab: `pnpm run benchmark:extension-memory`.
// Each address shows the same small page, see `MeasuredTab`.

const ROUNDS = Number(process.env.EXTENSION_MEMORY_ROUNDS ?? 1);
const PLAIN = "<main><h1>Page</h1><p>Text</p></main>";
// The bar goes below the element that YouTube names "player".
const PLAYER = `<main><div id="player" style="height:360px"><video></video></div><h1>Video</h1></main>`;

const PAGES = [
  { name: "Ordinary page", url: "https://example.com/article" },
  { name: "YouTube home", url: "https://www.youtube.com/" },
  {
    name: "YouTube video",
    url: "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    body: PLAYER,
  },
  { name: "X", url: "https://x.com/olivers_tools/status/2003467669782032737" },
  {
    name: "Reddit",
    url: "https://www.reddit.com/r/science/comments/1abcde/post/",
  },
  {
    name: "LinkedIn",
    url: "https://www.linkedin.com/feed/update/urn:li:activity:7000000000000000000/",
  },
  {
    name: "Facebook",
    url: "https://www.facebook.com/zuck/posts/10102577175875681",
  },
  { name: "Instagram", url: "https://www.instagram.com/p/CUbHfhpswxt/" },
  {
    name: "TikTok",
    url: "https://www.tiktok.com/@scout2015/video/6718335390845095173",
  },
  { name: "arXiv", url: "https://arxiv.org/abs/1706.03762" },
];

const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)]!;

const medianMemory = (reads: TabMemory[], bare: TabMemory): TabMemory => {
  const added = (key: keyof TabMemory) =>
    median(reads.map((read) => read[key])) - bare[key];
  return {
    jsHeap: added("jsHeap"),
    browserObjects: added("browserObjects"),
    footprint: added("footprint"),
    elements: added("elements"),
  };
};

test("the memory that Memex adds to a tab", async ({
  browser,
  screen,
  extension,
  signedInExtension,
}) => {
  void signedInExtension;
  const { namespace } = extension;
  const inPage = extension.inPage(browser);
  const sidebar = new ExtensionSidebarPageObject(inPage);
  const youtube = new ExtensionYoutubePageObject(screen, browser, inPage);
  let tabs = 0;
  const openTab = (body: string) =>
    MeasuredTab.open(browser as Browser, namespace, {
      title: `Memory ${++tabs}`,
      body,
    });

  const bare: TabMemory[] = [];
  const reads = PAGES.map(() => ({
    rest: [] as TabMemory[],
    open: [] as TabMemory[],
    closed: [] as TabMemory[],
    firstUseMs: [] as number[],
  }));

  for (let round = 0; round < ROUNDS; round++) {
    const empty = await openTab(PLAIN);
    await empty.showWithoutMemex(PLAIN);
    // The test engine puts its own script on each page that it reads.
    await expect(screen.getByRole("heading", "Page")).toBeVisible();
    await browser.evaluate(() => document.title);
    bare.push(await empty.read());
    await empty.close();
    for (const [index, page] of PAGES.entries()) {
      const isVideo = page.body === PLAYER;
      const tab = await openTab(page.body ?? PLAIN);
      await extension.openWebsite(browser, page.url);
      if (isVideo) await expect(youtube.addNote).toBeVisible();
      reads[index]!.rest.push(await tab.read());

      const started = performance.now();
      if (isVideo) await youtube.addNote.tap();
      else await browser.keyboard.press("Alt+n");
      await expect(sidebar.noteEditor).toBeVisible();
      reads[index]!.firstUseMs.push(performance.now() - started);
      reads[index]!.open.push(await tab.read());

      await sidebar.closeSidebar.tap();
      await expect(sidebar.noteEditor).toBeHidden();
      reads[index]!.closed.push(await tab.read());
      await tab.close();
    }
  }

  const [first] = bare;
  const bareTab = medianMemory(bare, {
    ...first!,
    jsHeap: 0,
    browserObjects: 0,
    footprint: 0,
    elements: 0,
  });
  const worker = await extension.serviceWorker();
  const report = {
    rounds: ROUNDS,
    bareTab,
    background: await readBackgroundHeap(worker.webSocketDebuggerUrl),
    pages: Object.fromEntries(
      PAGES.map(({ name }, index) => {
        const { rest, open, closed, firstUseMs } = reads[index]!;
        return [
          name,
          {
            rest: medianMemory(rest, bareTab),
            open: medianMemory(open, bareTab),
            closed: medianMemory(closed, bareTab),
            firstUseMs: Math.round(median(firstUseMs)),
          },
        ];
      }),
    ),
  };
  const file = process.env.EXTENSION_MEMORY_REPORT;
  if (!file) throw new Error("Run `pnpm run benchmark:extension-memory`");
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
});
