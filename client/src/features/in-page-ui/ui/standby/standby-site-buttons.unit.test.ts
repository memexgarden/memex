// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { createSiteButtonsStage } from "@/features/core/live/site-buttons/site-buttons-stage";
import {
  followStandbySiteButtons,
  type LoadSiteButtonsStage,
} from "./standby-site-buttons";

const nextTask = () => new Promise((resolve) => setTimeout(resolve));

const openPage = (url: string) =>
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(url);

it.each([
  [
    "of all sites",
    (): LoadSiteButtonsStage => async () => {
      throw new Error("Failed to fetch");
    },
  ],
  [
    "of this site",
    (): LoadSiteButtonsStage => async (loadApp) =>
      createSiteButtonsStage({
        loadButtons: () => Promise.reject(new Error("Failed to fetch")),
        loadApp,
        memexOrigin: "https://memex.garden",
        openTab: () => {},
        onLoadFailure: () => loadApp("page"),
      }),
  ],
])(
  "starts the app once when the code %s and the app both fail",
  async (_name, createLoad) => {
    openPage("https://arxiv.org/abs/2401.00001");
    const startApp = vi.fn(async () => {
      await nextTask();
      // The app did not start either.
      siteButtons.takeBack();
    });
    const siteButtons = followStandbySiteButtons({
      loadStage: createLoad(),
      loadApp: () => void startApp(),
      onLoadFailure: () => void startApp(),
      getSettings: () => null,
      onRemoved: () => {},
    });
    siteButtons.follow();
    for (let task = 0; task < 10; task += 1) await nextTask();
    expect(startApp).toHaveBeenCalledTimes(1);
  },
);
