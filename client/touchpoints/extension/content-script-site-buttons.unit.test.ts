import { expect, it, onTestFinished, vi } from "vitest";
import { arxivButtons } from "@/features/arxiv/ui/arxiv-buttons";
import { ArxivContentScriptLogic } from "@/features/arxiv/ui/arxiv-content-script-logic";
import { createPageStateAccountReader } from "@/features/core/utils/save-account";
import type { InPageStandbyHandoff } from "@/features/in-page-ui/types";
import {
  getNotice,
  pressNotice,
  setupStandbyPage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";
import { MEMEX_BACKEND_PROFILE_STORAGE_KEY } from "@/features/self-hosting/utils/backend-profile-storage-key";

const PAPER_URL = "https://arxiv.org/abs/2401.00001";
const PDF_URL = "https://arxiv.org/pdf/2401.00001";
const PAPER = `
  <ul><li><a class="abs-button download-pdf" href="/pdf/2401.00001">View PDF</a></li></ul>`;
const LIST = `
  <dl><dt><a href="/pdf/2401.00001" id="pdf-2401.00001">pdf</a>, <a href="/format/2401.00001">other</a></dt></dl>`;

const labels = () =>
  Array.from(document.querySelectorAll("li a"), (link) => link.textContent);
const getSaveButton = () =>
  document.querySelector<HTMLElement>(".memex-arxiv-save-button")!;
const nextTask = () => new Promise((resolve) => setTimeout(resolve));

/** An idle tab of the site, with its buttons and nothing else of Memex. */
async function setupSite(options: Parameters<typeof setupStandbyPage>[0] = {}) {
  const app = await setupStandbyPage({
    url: PAPER_URL,
    html: PAPER,
    ...options,
  });
  await app.waitForAnswer();
  await vi.waitFor(() =>
    expect(document.querySelector("[class*=memex-arxiv]")).toBeTruthy(),
  );
  expect(app.starts).toHaveLength(0);
  const saveContentEntity = vi.fn().mockResolvedValue({ id: "row-1" });
  return {
    ...app,
    saveContentEntity,
    /** The app is there, and starts the Logic of the site. */
    startLogic: async (
      handoff: InPageStandbyHandoff | undefined = app.starts.at(-1)?.handoff,
    ) => {
      const logic = new ArxivContentScriptLogic({
        document,
        readSaveAccount: createPageStateAccountReader(() => ({ id: "user-1" })),
        bgModules: { pageInteractions: { saveContentEntity } },
        siteButtons: handoff?.siteButtons,
      } as unknown as ConstructorParameters<typeof ArxivContentScriptLogic>[0]);
      await logic.initialize();
      onTestFinished(() => logic.cleanup());
      return logic;
    },
  };
}

it("shows the buttons and opens the reader without an app", async () => {
  const { starts } = await setupSite();
  expect(labels()).toEqual(["View PDF", "Save to Memex", "View in Memex"]);
  const sent = vi.fn();
  const listener = { addListener: vi.fn(), removeListener: vi.fn() };
  vi.spyOn(chrome.runtime, "connect").mockReturnValue({
    postMessage: sent,
    disconnect: vi.fn(),
    onMessage: listener,
    onDisconnect: listener,
  } as unknown as chrome.runtime.Port);
  const viewer = document.querySelector<HTMLAnchorElement>(
    ".memex-arxiv-viewer-button",
  )!;
  viewer.click();
  expect(sent).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      moduleName: "webExtension",
      methodName: "openTab",
      args: [{ url: viewer.href }],
    }),
  );
  expect(new URL(viewer.href).pathname).toBe(
    `/read/${encodeURIComponent(PDF_URL)}`,
  );
  expect(starts).toHaveLength(0);
});

it("opens the papers of a list on the server that the person uses", async () => {
  await setupSite({
    url: "https://arxiv.org/list/cs.AI/recent",
    html: LIST,
    prepare: ({ webExtAPIs }) =>
      webExtAPIs.storage.local.set({
        [MEMEX_BACKEND_PROFILE_STORAGE_KEY]: {
          schemaVersion: 1,
          activeProfileId: "own",
          profiles: [
            {
              id: "own",
              discovery: { publicOrigin: "https://memex.example.org" },
            },
          ],
        },
      }),
  });
  expect(document.querySelector("dt")?.textContent).toBe("pdf, other, memex");
  expect(
    document.querySelector<HTMLAnchorElement>(".memex-arxiv-list-viewer-link")
      ?.href,
  ).toBe(`https://memex.example.org/read/${encodeURIComponent(PDF_URL)}`);
});

it.each(["pointerdown", "focusin"])("loads the app at a %s", async (type) => {
  const { starts } = await setupSite();
  getSaveButton().dispatchEvent(new Event(type, { bubbles: true }));
  expect(starts).toMatchObject([{ app: "site-shell" }]);
  // Nobody pressed it yet.
  expect(getSaveButton().textContent).toBe("Save to Memex");
});

it("loads the app when the pointer rests on the button, and not when it passes", async () => {
  const { starts } = await setupSite();
  const button = getSaveButton();
  button.dispatchEvent(new Event("pointerenter"));
  button.dispatchEvent(new Event("pointerleave"));
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(starts).toHaveLength(0);
  button.dispatchEvent(new Event("pointerenter"));
  await vi.waitFor(() => expect(starts).toMatchObject([{ app: "site-shell" }]));
});

it.each([true, false])(
  "tells the Logic when the person came near before it: %s",
  async (isNear) => {
    const site = await setupSite();
    if (isNear)
      getSaveButton().dispatchEvent(new Event("focusin", { bubbles: true }));
    else void site.callPage("ui", "toggleSidebar", []);
    await vi.waitFor(() => expect(site.starts).toHaveLength(1));
    const prepare = vi.fn();
    site.starts[0].handoff.siteButtons?.connect(arxivButtons, {
      prepare,
      use: () => {},
      openTab: () => {},
    });
    expect(prepare).toHaveBeenCalledTimes(isNear ? 1 : 0);
  },
);

it("runs a press from before the app once, on the same button", async () => {
  const site = await setupSite();
  const button = getSaveButton();
  button.click();
  button.click();
  expect(button.textContent).toBe("Saved to Memex");
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);

  site.showUi();
  await nextTask();
  // The code of the Logic can come after the shell is ready.
  await site.startLogic();
  await vi.waitFor(() => expect(button.hasAttribute("aria-busy")).toBe(false));
  expect(site.saveContentEntity.mock.calls).toEqual([
    [{ data: { url: PDF_URL }, expectedUserId: "user-1" }],
  ]);
  expect(labels()).toEqual(["View PDF", "Saved to Memex", "View in Memex"]);
  expect(getSaveButton()).toBe(button);

  button.click();
  expect(site.saveContentEntity).toHaveBeenCalledTimes(2);
  expect(site.starts).toHaveLength(1);
});

it("adds no second set when the Logic comes before the code of the buttons", async () => {
  const site = await setupStandbyPage({ url: PAPER_URL, html: PAPER });
  void site.callPage("ui", "toggleSidebar", []);
  const [start] = site.starts;
  expect(start?.app ?? "site-shell").toBe("site-shell");
  const logic = new ArxivContentScriptLogic({
    document,
    siteButtons: start?.handoff.siteButtons,
  } as unknown as ConstructorParameters<typeof ArxivContentScriptLogic>[0]);
  await logic.initialize();
  await site.waitForAnswer();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(labels()).toEqual(["View PDF", "Save to Memex", "View in Memex"]);
  await logic.cleanup();
});

it("tells that the app failed to load, and saves at the next try", async () => {
  const site = await setupSite();
  const button = getSaveButton();
  button.click();
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() =>
    expect(button.textContent).toBe("Save failed. Try again"),
  );
  expect(button.hasAttribute("aria-busy")).toBe(false);
  expect(getNotice()?.textContent).toContain("Memex could not load.");
  // The pointer passes the button on its way to the notice.
  button.dispatchEvent(new Event("focusin"));
  expect(site.starts).toHaveLength(1);

  pressNotice("Try again");
  expect(site.starts).toHaveLength(2);
  expect(button.textContent).toBe("Saved to Memex");
  await site.startLogic();
  await vi.waitFor(() =>
    expect(site.saveContentEntity).toHaveBeenCalledTimes(1),
  );
});

it("forgets the press when the person closes the message", async () => {
  const site = await setupSite();
  getSaveButton().click();
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() => expect(getNotice()).toBeTruthy());
  pressNotice("Close");
  getSaveButton().dispatchEvent(new Event("focusin"));
  await site.startLogic();
  expect(site.saveContentEntity).not.toHaveBeenCalled();
});

const ACCOUNT_EVENTS = [
  // The session is that of the next account already, and its profile loads.
  { type: "accountChangeStarted", replacesAccount: true },
  { type: "authStateChanged", user: { id: "user-2" }, hasAuthSession: true },
  { type: "authStateChanged", user: null, hasAuthSession: false },
];

it.each([
  ...ACCOUNT_EVENTS.map((event) => ({ event, isShellReady: false })),
  // The Logic of the site connects later than the shell takes over.
  ...ACCOUNT_EVENTS.map((event) => ({ event, isShellReady: true })),
])(
  "does not save for the next account: $event.type, shell ready: $isShellReady",
  async ({ event, isShellReady }) => {
    const site = await setupSite();
    getSaveButton().click();
    if (isShellReady) site.showUi();
    site.modules.auth.events.emitDetached(event as never);
    expect(getSaveButton().textContent).toBe("Save failed. Try again");
    await site.startLogic();
    await nextTask();
    expect(site.saveContentEntity).not.toHaveBeenCalled();

    getSaveButton().click();
    await vi.waitFor(() =>
      expect(site.saveContentEntity).toHaveBeenCalledTimes(1),
    );
  },
);

it("follows the account again after the app failed to start", async () => {
  const site = await setupSite();
  getSaveButton().click();
  site.starts[0].handoff.siteButtons?.remove();
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() => expect(getSaveButton()).toBeTruthy());
  getSaveButton().click();
  site.modules.auth.events.emitDetached(ACCOUNT_EVENTS[1] as never);
  expect(getSaveButton().textContent).toBe("Save failed. Try again");
});

it("does not listen for accounts after the buttons left", async () => {
  const site = await setupSite();
  const countListeners = () => site.runtime.onMessage.listenerCount;
  getSaveButton().click();
  site.showUi();
  const count = countListeners();
  site.starts[0].handoff.siteButtons?.remove();
  expect(countListeners()).toBe(count - 1);
});

it.each([{ isShellReady: false }, { isShellReady: true }])(
  "offers a reload after a press when the Logic of the site cannot load, shell ready: $isShellReady",
  async ({ isShellReady }) => {
    const site = await setupSite();
    const reload = vi
      .spyOn(window.location, "reload")
      .mockImplementation(() => {});
    getSaveButton().click();
    if (isShellReady) site.showUi();
    site.starts[0].handoff.siteButtons?.handleLogicFailure();
    if (!isShellReady) site.showUi();
    expect(getSaveButton().textContent).toBe("Save failed. Try again");
    expect(getNotice()?.textContent).toContain("Memex could not load.");
    pressNotice("Close");
    expect(getNotice()).toBeNull();

    getSaveButton().click();
    expect(getSaveButton().textContent).toBe("Save failed. Try again");
    expect(site.starts).toHaveLength(1);
    pressNotice("Reload");
    expect(reload).toHaveBeenCalledTimes(1);
  },
);

it("tells nobody that the Logic of the site failed before a press", async () => {
  const site = await setupSite();
  getSaveButton().dispatchEvent(new Event("focusin", { bubbles: true }));
  site.showUi();
  site.starts[0].handoff.siteButtons?.handleLogicFailure();
  expect(getNotice()).toBeNull();

  site.disconnectExtension();
  getSaveButton().click();
  expect(getNotice()?.textContent).toContain("Memex was updated.");
  site.starts[0].handoff.siteButtons?.remove();
  expect(getNotice()).toBeNull();
});

it("says that Memex was updated when the background does not answer", async () => {
  const site = await setupSite();
  site.disconnectExtension();
  getSaveButton().click();
  expect(getSaveButton().textContent).toBe("Save failed. Try again");
  expect(getNotice()?.textContent).toContain("Memex was updated.");
  expect(site.starts).toHaveLength(0);
});

it("says again that Memex was updated at a press on a button of Memex", async () => {
  const site = await setupSite();
  site.disconnectExtension();
  getSaveButton().click();
  pressNotice("Close");
  getSaveButton().click();
  expect(getNotice()?.textContent).toContain("Memex was updated.");
});

it.each(["update", "failed Logic"])(
  "says it once at the presses on a button of the site itself: %s",
  async (reason) => {
    const site = await setupStandbyPage({
      url: "https://x.com/home",
      html: `
        <article>
          <a href="/memex/status/1"><time></time></a>
          <button data-testid="like"></button>
        </article>`,
      prepare: () => vi.stubGlobal("Element", window.Element),
    });
    await site.waitForAnswer();
    await nextTask();
    const like = () =>
      document.querySelector<HTMLElement>("[data-testid=like]")!.click();
    if (reason === "update") {
      site.disconnectExtension();
      like();
    } else {
      like();
      expect(site.starts).toHaveLength(1);
      site.showUi();
      site.starts[0].handoff.siteButtons?.handleLogicFailure();
    }
    expect(getNotice()).toBeTruthy();
    like();
    pressNotice("Close");
    like();
    expect(getNotice()).toBeNull();
  },
);

it("takes the buttons away with the standby", async () => {
  const site = await setupSite();
  site.modules.settings.events.emitDetached({ type: "uninstall" });
  expect(site.onRemoved).toHaveBeenCalledTimes(1);
  expect(document.body.innerHTML).toBe(PAPER);
});

it("takes the buttons away with the Logic that answers them", async () => {
  const site = await setupSite();
  getSaveButton().click();
  const logic = await site.startLogic();
  site.showUi();
  await logic.cleanup();
  expect(document.body.innerHTML).toBe(PAPER);
});

it("replaces the buttons that a script from before an update left", async () => {
  await setupSite({
    html: PAPER.replace(
      "</ul>",
      '<li class="memex-arxiv-save-list-item"><a class="memex-arxiv-save-button">Old</a></li></ul>',
    ),
  });
  expect(labels()).toEqual(["View PDF", "Save to Memex", "View in Memex"]);
});

it("waits for a hidden tab, and leaves with the page of the site", async () => {
  let isHidden = true;
  const site = await setupStandbyPage({
    url: PAPER_URL,
    html: PAPER,
    prepare: () =>
      vi
        .spyOn(document, "visibilityState", "get")
        .mockImplementation(() => (isHidden ? "hidden" : "visible")),
  });
  await nextTask();
  expect(labels()).toEqual(["View PDF"]);
  expect(site.countChecks()).toBe(0);

  isHidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(labels()).toHaveLength(3));
  const openPage = (url: string) => {
    (
      window as unknown as { happyDOM: { setURL(url: string): void } }
    ).happyDOM.setURL(url);
    window.dispatchEvent(new Event("popstate"));
  };
  openPage("https://arxiv.org/");
  expect(labels()).toEqual(["View PDF"]);
  openPage(PAPER_URL);
  await vi.waitFor(() => expect(labels()).toHaveLength(3));
  expect(site.starts).toHaveLength(0);
});

it("leaves an address on which Memex does not run", async () => {
  const site = await setupSite();
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL("https://x.com/i/oauth2/authorize");
  window.dispatchEvent(new Event("popstate"));
  expect(labels()).toEqual(["View PDF"]);
  expect(site.onRemoved).toHaveBeenCalledTimes(1);
  expect(site.onBlockedAddress).toHaveBeenCalledTimes(1);
});
