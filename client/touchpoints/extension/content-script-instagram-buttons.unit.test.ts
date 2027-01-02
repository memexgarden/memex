import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Effect } from "effect";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  InstagramContentScriptLogic,
  type InstagramContentScriptInteractionEvent,
} from "@/features/instagram/ui/instagram-content-script-logic";
import { HOST_PAGE_FONT_PATH } from "@/features/core/utils/host-page-font";
import type { InPageStandbyHandoff } from "@/features/in-page-ui/types";
import {
  getNotice,
  pressNotice,
  setupStandbyPage,
} from "@/features/in-page-ui/ui/standby/test-standby-page";
import { EXTENSION_BUNDLED_FONTS_DIR } from "./scripts/extension-static.mjs";

const POST = "https://www.instagram.com/p/DaOJhJIklSi/";
const OTHER_POST = "https://www.instagram.com/reel/DaOJhJIklSj/";
const PAGE = `
  <article>
    <a href="${POST}">Post</a>
    <video></video>
    <button><svg aria-label="Like"></svg></button>
  </article>`;

const nextTask = () => new Promise((resolve) => setTimeout(resolve));
const like = () =>
  document.querySelector<HTMLElement>("article > button")!.click();
const findControls = () =>
  document.querySelector("[data-memex-instagram-video-host]")?.shadowRoot;
const getMuteButton = () =>
  findControls()!.querySelector<HTMLElement>(".mute-button")!;

/** An idle tab of Instagram, whose background has this mute choice. */
async function setupInstagram({
  storedMuted = null,
  readError,
  signedIn = "user-1",
}: {
  storedMuted?: boolean | null;
  /** The background cannot read the choice. */
  readError?: { message: string };
  signedIn?: string;
} = {}) {
  const sent: { methodName: string; args: unknown[] }[] = [];
  const site = await setupStandbyPage({
    url: "https://www.instagram.com/",
    html: PAGE,
    prepare: () => {
      for (const name of ["HTMLVideoElement", "Element"] as const)
        vi.stubGlobal(name, window[name]);
    },
  });
  const listeners = new Set<(message: unknown) => void>();
  vi.spyOn(chrome.runtime, "connect").mockImplementation(
    () =>
      ({
        postMessage: (request: {
          id: string;
          methodName: string;
          args: unknown[];
        }) => {
          sent.push(request);
          queueMicrotask(() => {
            for (const listener of listeners)
              listener({
                type: "RPC_RESPONSE",
                id: request.id,
                ...(readError ? { error: readError } : { result: storedMuted }),
              });
          });
        },
        disconnect: () => {},
        onMessage: {
          addListener: (listener: (message: unknown) => void) =>
            listeners.add(listener),
          removeListener: (listener: (message: unknown) => void) =>
            listeners.delete(listener),
        },
        onDisconnect: { addListener: () => {}, removeListener: () => {} },
      }) as unknown as chrome.runtime.Port,
  );
  await site.waitForAnswer();
  await vi.waitFor(() => expect(findControls()).toBeTruthy());
  expect(site.starts).toHaveLength(0);
  const account = { userId: signedIn };
  const setVideoMutedPreference = vi.fn(async () => {});
  return {
    ...site,
    account,
    sent,
    setVideoMutedPreference,
    startLogic: async (
      handoff: InPageStandbyHandoff = site.starts.at(-1)!.handoff,
    ) => {
      const logic = new InstagramContentScriptLogic({
        document,
        readSaveAccount: () => Effect.sync(() => ({ ...account })),
        bgModules: { instagram: { setVideoMutedPreference } },
        siteButtons: handoff.siteButtons,
      } as unknown as ConstructorParameters<
        typeof InstagramContentScriptLogic
      >[0]);
      await logic.initialize();
      onTestFinished(() => logic.cleanup());
      const saves: InstagramContentScriptInteractionEvent[] = [];
      return {
        logic,
        saves,
        /** The part that saves loads after the Logic. */
        listenToSaves: () => {
          logic.events.listen((event) => void saves.push(event));
          logic.handleSaveListenerReady();
        },
      };
    },
  };
}

it("controls the videos with the stored mute choice, without an app", async () => {
  const { sent, starts } = await setupInstagram({ storedMuted: true });
  const video = document.querySelector("video")!;
  await vi.waitFor(() => expect(video.muted).toBe(true));
  expect(sent).toEqual([
    expect.objectContaining({
      type: "RPC_REQUEST",
      moduleName: "instagram",
      methodName: "getVideoMutedPreference",
      args: [],
    }),
  ]);
  const speed =
    findControls()!.querySelector<HTMLInputElement>(".speed-input")!;
  speed.value = "2";
  speed.dispatchEvent(new Event("input", { bubbles: true }));
  expect(video.playbackRate).toBe(2);
  expect(starts).toHaveLength(0);
});

it("reports a failed read of the mute choice, and leaves the sound alone", async () => {
  const { reports } = await setupInstagram({
    readError: { message: "Storage is gone" },
  });
  await vi.waitFor(() =>
    expect(reports).toEqual([
      expect.objectContaining({
        context: "instagram:read-video-muted-preference",
        errorClass: "yellow",
      }),
    ]),
  );
  expect(document.querySelector("video")!.muted).toBe(false);
});

it("mutes at once, and stores the choices in their order when the app is there", async () => {
  const site = await setupInstagram();
  const video = document.querySelector("video")!;
  getMuteButton().click();
  expect(video.muted).toBe(true);
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);
  getMuteButton().click();
  expect(video.muted).toBe(false);

  const controls = findControls();
  await site.startLogic();
  await vi.waitFor(() =>
    expect(site.setVideoMutedPreference.mock.calls).toEqual([[true], [false]]),
  );
  expect(findControls()).toBe(controls);
});

it("runs a like from before the app once, with the post and the account of then", async () => {
  const site = await setupInstagram();
  like();
  expect(site.starts).toMatchObject([{ app: "site-shell" }]);
  document.querySelector("article > a")!.setAttribute("href", OTHER_POST);

  const { listenToSaves, saves } = await site.startLogic();
  site.showUi();
  await nextTask();
  expect(saves).toEqual([]);
  site.account.userId = "user-2";
  listenToSaves();

  const interaction = { saveType: "like", url: POST };
  expect(saves).toMatchObject([{ interaction }]);
  await expect(Effect.runPromise(saves[0].readOwner!)).resolves.toBe("user-1");

  like();
  expect(saves).toHaveLength(2);
  expect(saves[1]).toEqual({
    type: "interaction",
    interaction: { saveType: "like", url: OTHER_POST },
  });
});

it("does not load the app at a click on anything else", async () => {
  const { starts } = await setupInstagram();
  document.querySelector<HTMLElement>("article > a")!.click();
  document.querySelector("svg")!.setAttribute("aria-label", "Comment");
  like();
  expect(starts).toHaveLength(0);
});

it("tells that the app failed to load, and saves the like at the next try", async () => {
  const site = await setupInstagram();
  like();
  site.starts[0].fail(new Error("Failed to fetch"));
  await vi.waitFor(() =>
    expect(getNotice()?.textContent).toContain("Memex could not load."),
  );
  pressNotice("Try again");
  expect(site.starts).toHaveLength(2);
  const { listenToSaves, saves } = await site.startLogic();
  listenToSaves();
  expect(saves).toHaveLength(1);
});

it("does not save a like for an account that signs in before the app", async () => {
  const site = await setupInstagram();
  like();
  site.modules.auth.events.emitDetached({
    type: "authStateChanged",
    user: { id: "user-2" },
  } as never);
  const { listenToSaves, saves } = await site.startLogic();
  listenToSaves();
  expect(saves).toEqual([]);
});

it("takes the controls, the font and the listeners away with the standby", async () => {
  const site = await setupInstagram();
  expect(document.head.textContent).toContain(HOST_PAGE_FONT_PATH);
  site.modules.settings.events.emitDetached({ type: "uninstall" });
  expect(site.onRemoved).toHaveBeenCalledTimes(1);
  expect(findControls()).toBeUndefined();
  expect(document.head.textContent).not.toContain(HOST_PAGE_FONT_PATH);
  like();
  expect(site.starts).toHaveLength(0);
});

it("uses the font file that the build puts next to the styles of the app", () => {
  const css = readFileSync(
    createRequire(import.meta.url).resolve("cal-sans"),
    "utf8",
  );
  const fileName = HOST_PAGE_FONT_PATH.split("/").at(-1);
  expect(HOST_PAGE_FONT_PATH).toBe(
    `${EXTENSION_BUNDLED_FONTS_DIR}/${fileName}`,
  );
  expect(css).toContain(`/${fileName}")`);
});
