import { Effect } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  getNotice,
  pressNotice,
  setupStandbyPage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";
import { TwitterContentScriptLogic } from "./twitter-content-script-logic";

const POST_URL = "https://x.com/writer/status/11";
const PAGE = `
  <article data-testid="tweet">
    <a href="/writer/status/11"><time>1h</time></a>
    <div data-engagement-action="like"><button id="like"></button></div>
    <div data-engagement-action="bookmark"><button id="bookmark" aria-pressed="true"></button></div>
    <div data-engagement-action="retweet"><button id="repost"></button></div>
    <button data-testid="retweet"></button>
    <button data-testid="reply"></button>
  </article>
  <div role="menu" aria-labelledby="repost">
    <div role="menuitem" id="confirm"></div>
    <div role="menuitem" id="quote"></div>
  </div>`;
const LEGACY_MENU = `<div data-testid="retweetConfirm"></div>`;

const press = (selector: string) =>
  document.querySelector<HTMLElement>(selector)!.click();
const nextTask = () => new Promise((resolve) => setTimeout(resolve));

/** An idle tab of X, and nothing else of Memex. */
async function setupSite() {
  const site = await setupStandbyPage({
    url: "https://x.com/home",
    html: PAGE,
    // The runtime of the tests has only some of the classes of the browser.
    prepare: () => vi.stubGlobal("Element", window.Element),
  });
  await site.waitForAnswer();
  // The code of the buttons loads beside the answer.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(site.starts).toHaveLength(0);
  const saved: unknown[] = [];
  const owners: (string | undefined)[] = [];
  let account = "user-1";
  const reported: unknown[] = [];
  return {
    ...site,
    saved,
    reported,
    owners,
    signInOther: () => {
      account = "user-2";
    },
    /** The app is there, and starts the Logic of the site. */
    startLogic: async () => {
      const logic = new TwitterContentScriptLogic({
        window,
        document,
        bgModules: {
          errorHandling: {
            events: { emitDetached: (event: unknown) => reported.push(event) },
          },
        },
        readSaveAccount: () => Effect.sync(() => ({ userId: account })),
        siteButtons: site.starts.at(-1)?.handoff.siteButtons,
      } as unknown as ConstructorParameters<
        typeof TwitterContentScriptLogic
      >[0]);
      await logic.initialize();
      onTestFinished(() => logic.cleanup());
      return logic;
    },
    answer: (logic: TwitterContentScriptLogic) =>
      logic.answerInteractions(
        async ({ interaction, isOneClickRepost, readOwner }) => {
          if (isOneClickRepost && !(await isOneClickRepost)) return;
          saved.push(interaction);
          if (readOwner) owners.push(await Effect.runPromise(readOwner));
        },
      ),
  };
}

it("adds nothing to the page and loads nothing for other clicks", async () => {
  const site = await setupSite();
  expect(document.body.innerHTML).toBe(PAGE);
  // An undo, a menu that opens, a quote, a reply and the place around a button.
  for (const other of [
    "#bookmark",
    "#repost",
    "#quote",
    '[data-testid="reply"]',
    '[data-engagement-action="like"]',
  ]) {
    press(other);
  }
  expect(site.starts).toHaveLength(0);
});

it("saves the clicks from before the app once, for the post of the click", async () => {
  const site = await setupSite();
  // X toggles its button at the click.
  const like = document.querySelector("#like")!;
  like.addEventListener("click", () =>
    like.setAttribute("aria-pressed", "true"),
  );
  press("#like");
  press("#confirm");
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);

  document.body.innerHTML = "";
  const logic = await site.startLogic();
  await nextTask();
  // The code that saves can come after the Logic.
  expect(site.saved).toEqual([]);
  site.signInOther();
  site.answer(logic);
  await nextTask();
  expect(site.saved).toEqual([
    { saveType: "like", url: POST_URL },
    { saveType: "retweet", url: POST_URL },
  ]);
  expect(site.owners).toEqual(["user-1", "user-1"]);
});

it("saves a click after the app loaded, with no second load", async () => {
  const site = await setupSite();
  press("#like");
  site.answer(await site.startLogic());
  site.showUi();
  document.querySelector("#bookmark")!.removeAttribute("aria-pressed");
  press("#bookmark");
  await nextTask();
  expect(site.saved).toEqual([
    { saveType: "like", url: POST_URL },
    { saveType: "bookmark", url: POST_URL },
  ]);
  expect(site.starts).toHaveLength(1);
});

it.each([
  { when: "nothing else happens", saves: 1, act: () => {} },
  {
    when: "the person clicks something else",
    saves: 1,
    act: () => press("#quote"),
  },
  {
    when: "a menu opens and stays",
    saves: 0,
    act: () => document.body.insertAdjacentHTML("beforeend", LEGACY_MENU),
  },
  {
    when: "a menu opens and the person closes it",
    saves: 0,
    act: () => {
      document.body.insertAdjacentHTML("beforeend", LEGACY_MENU);
      press("#quote");
      document.querySelector('[data-testid="retweetConfirm"]')!.remove();
      press("#quote");
    },
  },
  {
    when: "the person confirms in the menu",
    saves: 1,
    act: () => {
      document.body.insertAdjacentHTML("beforeend", LEGACY_MENU);
      press('[data-testid="retweetConfirm"]');
      document.querySelector('[data-testid="retweetConfirm"]')!.remove();
    },
  },
])(
  "saves $saves time(s) for a repost button from before the app when $when",
  async ({ act, saves }) => {
    const site = await setupSite();
    press('[data-testid="retweet"]');
    act();
    site.answer(await site.startLogic());
    await nextTask();
    expect(site.saved).toEqual(
      Array.from({ length: saves }, () => ({
        saveType: "retweet",
        url: POST_URL,
      })),
    );
  },
);

it("reports a click on a post without an address", async () => {
  const site = await setupSite();
  document.querySelector("a")!.remove();
  press("#like");
  site.answer(await site.startLogic());
  await nextTask();
  expect(site.saved).toEqual([]);
  expect(site.reported).toMatchObject([
    {
      type: "captureError",
      options: { context: "cs-x-interaction", errorClass: "green" },
    },
  ]);
});

it("tells that the app failed to load, and saves at the next try", async () => {
  const site = await setupSite();
  press("#like");
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() =>
    expect(getNotice()?.textContent).toContain("Memex could not load."),
  );
  pressNotice("Try again");
  expect(site.starts).toHaveLength(2);
  site.answer(await site.startLogic());
  await nextTask();
  expect(site.saved).toEqual([{ saveType: "like", url: POST_URL }]);
});

it("does not save for an account that signs in after the click", async () => {
  const site = await setupSite();
  press("#like");
  site.modules.auth.events.emitDetached({
    type: "authStateChanged",
    user: { id: "user-2" },
  } as never);
  site.answer(await site.startLogic());
  await nextTask();
  expect(site.saved).toEqual([]);
});

it("stops with the Logic that answers it", async () => {
  const site = await setupSite();
  press("#like");
  const logic = await site.startLogic();
  site.showUi();
  await logic.cleanup();
  press("#like");
  await nextTask();
  expect(site.saved).toEqual([]);
  expect(site.starts).toHaveLength(1);
});

it("stops with the standby", async () => {
  const site = await setupSite();
  site.remove();
  press("#like");
  expect(site.starts).toHaveLength(0);
});
