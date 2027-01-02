import { expect, it, onTestFinished, vi } from "vitest";
import { EventEmitter } from "@app/common/features/core/events/event-emitter";
import type { ExtUIEvent } from "@/features/core/live/ui/types";
import { createPageStateAccountReader } from "@/features/core/utils/save-account";
import {
  getNotice,
  pressNotice,
  setupStandbyPage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";
import { LinkedInContentScriptLogic } from "./linkedin-content-script-logic";

const post = (id: number) =>
  `https://www.linkedin.com/feed/update/urn:li:activity:${id}/`;
const embedHref = (id: number) =>
  `/preload/embed-modal/?targetUrn=${encodeURIComponent(`urn:li:activity:${id}`)}`;
const FEED = `<article><a href="/feed/update/urn:li:activity:9/">Quoted</a><div id="menu"></div></article>`;
const MENU = `
  <div role="menuitem"><svg></svg><div><p>Save</p></div></div>
  <a role="menuitem" href="${embedHref(1)}"><svg></svg><div><p>Embed this post</p></div></a>`;

const labels = () =>
  Array.from(
    document.querySelectorAll('[role="menuitem"] p'),
    (label) => label.textContent,
  );
const getSaveItem = () =>
  document.querySelector<HTMLElement>(".memex-linkedin-save-post-menu-item")!;
const getPill = () =>
  document.querySelector<HTMLElement>(".memex-linkedin-add-tags-pill")!;
const nextTask = () => new Promise((resolve) => setTimeout(resolve));
const setActivation = (isActive: boolean) =>
  vi.stubGlobal(
    "navigator",
    new Proxy(navigator, {
      get: (target, key) =>
        key === "userActivation"
          ? { isActive }
          : (Reflect.get(target, key, target) as unknown),
    }),
  );

/** The runtime of the tests has only some of the classes of the browser. */
function stubPageClasses(): void {
  for (const name of [
    "DOMParser",
    "Element",
    "HTMLAnchorElement",
    "SVGSVGElement",
  ] as const) {
    vi.stubGlobal(name, window[name]);
  }
}

/** LinkedIn puts the items of a menu on the page when the person opens it. */
async function openMenu(): Promise<void> {
  document.getElementById("menu")!.innerHTML = MENU;
  await vi.waitFor(() => expect(getSaveItem()).toBeTruthy());
}

async function setupSite(options?: Parameters<typeof setupStandbyPage>[0]) {
  const site = await setupStandbyPage({
    url: "https://www.linkedin.com/feed/",
    html: FEED,
    ...options,
    prepare: (app) => {
      stubPageClasses();
      return options?.prepare?.(app);
    },
  });
  await site.waitForAnswer();
  // The code of the buttons loads beside the answer.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(site.starts).toHaveLength(0);
  const saveContentEntity = vi.fn().mockResolvedValue({ id: "row-1" });
  return {
    ...site,
    saveContentEntity,
    startLogic: async () => {
      const logic = new LinkedInContentScriptLogic({
        document,
        readSaveAccount: createPageStateAccountReader(() => ({ id: "user-1" })),
        services: { logger: { error: vi.fn() } },
        bgModules: {
          pageInteractions: { saveContentEntity },
          errorHandling: { events: { emitDetached: vi.fn() } },
        },
        siteButtons: site.starts.at(-1)?.handoff.siteButtons,
      } as unknown as ConstructorParameters<
        typeof LinkedInContentScriptLogic
      >[0]);
      await logic.initialize();
      onTestFinished(() => logic.cleanup());
      return logic;
    },
  };
}

it("adds its items without an app, which loads when the person opens a menu", async () => {
  const site = await setupSite();
  setActivation(true);
  await openMenu();
  expect(labels()).toEqual([
    "Save",
    "Save to Memex",
    "Open Post in new Tab",
    "Embed this post",
  ]);
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);
});

it("does not load the app for a menu that nobody opened, until the person is on an item", async () => {
  const site = await setupSite();
  setActivation(false);
  await openMenu();
  expect(site.starts).toHaveLength(0);
  getSaveItem().dispatchEvent(new Event("focusin"));
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);
});

it("saves the post of a press from before the app once, also after its menu closed", async () => {
  const site = await setupSite();
  await openMenu();
  getSaveItem().click();
  getSaveItem().click();
  expect(labels()[1]).toBe("Saving...");
  expect(getSaveItem().getAttribute("aria-busy")).toBe("true");

  // The person closes the menu, opens it again and presses again.
  document.getElementById("menu")!.innerHTML = "";
  await openMenu();
  expect(labels()[1]).toBe("Save to Memex");
  getSaveItem().click();
  document.body.innerHTML = "";

  await site.startLogic();
  await vi.waitFor(() =>
    expect(site.saveContentEntity).toHaveBeenCalledTimes(1),
  );
  await nextTask();
  expect(site.saveContentEntity.mock.calls).toMatchObject([
    [
      {
        data: { type: "linkedin", url: post(1), quoted_post_url: post(9) },
        expectedUserId: "user-1",
      },
    ],
  ]);
});

it("shows the result on the item that the person pressed before the app", async () => {
  const site = await setupSite();
  await openMenu();
  const item = getSaveItem();
  item.click();
  await site.startLogic();
  await vi.waitFor(() => expect(labels()[1]).toBe("Saved to Memex"));
  expect(getSaveItem()).toBe(item);
  item.click();
  await nextTask();
  expect(site.saveContentEntity).toHaveBeenCalledTimes(1);
});

it("opens the tag picker for a press from before the app, once it has the events", async () => {
  const site = await setupSite();
  await openMenu();
  const pill = getPill();
  pill.dispatchEvent(new Event("pointerup", { bubbles: true }));
  await nextTask();
  document.getElementById("menu")!.innerHTML = "";

  const logic = await site.startLogic();
  const received: ExtUIEvent[] = [];
  const events = new EventEmitter<ExtUIEvent>();
  events.listen((event) => void received.push(event));
  logic.attachEvents(events);
  logic.attachEvents(events);
  expect(received).toEqual([
    {
      type: "linkedinPostTagPickerRequested",
      postUrl: post(1),
      targetElement: pill,
    },
  ]);
});

it("tells that the app failed to load, and saves at the next try", async () => {
  const site = await setupSite();
  await openMenu();
  getSaveItem().click();
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() => expect(labels()[1]).toBe("Error saving"));
  expect(getNotice()?.textContent).toContain("Memex could not load.");
  pressNotice("Try again");
  expect(labels()[1]).toBe("Saving...");
  expect(site.starts).toHaveLength(2);
  await site.startLogic();
  await vi.waitFor(() => expect(labels()[1]).toBe("Saved to Memex"));
  expect(site.saveContentEntity).toHaveBeenCalledTimes(1);
});

it("does not save for an account that signs in after the press", async () => {
  const site = await setupSite();
  await openMenu();
  getSaveItem().click();
  site.modules.auth.events.emitDetached({
    type: "authStateChanged",
    user: { id: "user-2" },
  } as never);
  expect(labels()[1]).toBe("Error saving");
  await site.startLogic();
  expect(site.saveContentEntity).not.toHaveBeenCalled();
});

it.each(["standby", "Logic"])(
  "takes its items away with the %s",
  async (owner) => {
    const site = await setupSite();
    await openMenu();
    if (owner === "standby") site.remove();
    else await (await site.startLogic()).cleanup();
    expect(labels()).toEqual(["Save", "Embed this post"]);
    document.getElementById("menu")!.innerHTML = MENU;
    await nextTask();
    expect(labels()).toEqual(["Save", "Embed this post"]);
  },
);

it("replaces the items that a script from before an update left", async () => {
  await setupSite({
    html: `<div id="menu">${MENU}<a role="menuitem" class="memex-linkedin-save-post-menu-item" data-load-state="running"><div><p>Old</p></div></a></div>`,
    prepare: () => setActivation(false),
  });
  expect(labels()).toEqual([
    "Save",
    "Save to Memex",
    "Open Post in new Tab",
    "Embed this post",
  ]);
});
