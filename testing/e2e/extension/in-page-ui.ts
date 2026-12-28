import type { Browser } from "@e2e-dev/web";

/**
 * The elements with an open shadow root that hold Memex on a website: the
 * in-page UI (sidebar, tooltip, ribbon), and the standby with the same corner
 * trigger, which loads that UI at the first use.
 */
const IN_PAGE_UI_HOST_SELECTOR = "#memex-in-page-ui-host";
const IN_PAGE_STANDBY_HOST_SELECTOR = "#memex-in-page-standby-host";
export const IN_PAGE_HOSTS_SELECTOR = `:is(${IN_PAGE_UI_HOST_SELECTOR}, ${IN_PAGE_STANDBY_HOST_SELECTOR})`;

/** All of them, with the toolbar for selected text that loads before the UI. */
export const IN_PAGE_SURFACES_SELECTOR = `:is(${IN_PAGE_UI_HOST_SELECTOR}, ${IN_PAGE_STANDBY_HOST_SELECTOR}, #memex-in-page-standby-toolbar-host)`;

/**
 * The corner trigger. It takes part in the page once the in-page sidebar has
 * loaded, or once the standby knows that the page is not saved. A readiness
 * signal, not a control to use: hovering it swaps it for the action ribbon.
 * (CSS through the open shadow root.)
 */
const IN_PAGE_UI_TRIGGER = '[aria-label="Open Memex actions"]';
const IN_PAGE_UI_READY_SELECTOR = `:is(${IN_PAGE_UI_HOST_SELECTOR} ${IN_PAGE_UI_TRIGGER}, ${IN_PAGE_STANDBY_HOST_SELECTOR} .trigger:not([hidden]) ${IN_PAGE_UI_TRIGGER})`;

/**
 * Waits for the corner trigger that a person can use. It belongs to the
 * full in-page UI where that starts with the page, for example on a saved page
 * or on YouTube, and to the standby everywhere else. The standby host can
 * outlive its trigger while the full UI takes over.
 */
export async function waitForInPageUi(
  browser: Browser,
  _url: string,
): Promise<void> {
  await browser
    .locator(IN_PAGE_UI_READY_SELECTOR)
    .waitFor({ state: "attached", timeout: 30_000 });
}
