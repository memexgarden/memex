import type { Browser } from "@e2e-dev/web";
import type { Evidence } from "../evidence.ts";
import type { ExtensionHarness } from "./helpers.ts";

const PROMPT_PATHS = {
  connect: "prompt.html?mode=connect",
  "auto-update": "prompt.html?mode=permissions&reason=auto-update",
  "video-transcription":
    "prompt.html?mode=permissions&reason=video-transcription",
};

/**
 * Chrome rejects `permissions.request` without a click in the real popup window,
 * keeping the prompt open. A new tab in the browser window can auto-resolve and
 * close itself before `evidence.capture()` runs, so mirror that rejection here.
 */
const NEED_CLICK_FOR_PERMISSION =
  'chrome.permissions.request = () => Promise.reject(new Error("This function must be called during a user gesture."));';

/** Simulates a background command failure so the connect prompt shows its error alert. */
export const FAIL_CONNECT_PROMPT_LOAD =
  'chrome.runtime.sendMessage = () => Promise.reject(new Error("Could not reach the extension background."));';

const PROMPT_SIZE = { width: 460, height: 560 };

/**
 * Takes review pictures of a window that the extension opened itself. The
 * engine cannot show that window, so a second tab shows the same page during
 * `capture` at the popup's real size (or narrower when the run already uses a
 * narrower viewport). Only a run that saves evidence opens the tab: real user
 * flows and assertions stay in the real window, and any interaction inside
 * `capture` exists solely to trigger a local UI state (such as a grant error)
 * for its screenshot.
 */
export async function capturePrompt({
  browser,
  extension,
  evidence,
  prompt,
  viewport,
  beforeLoadScript,
  capture,
}: {
  browser: Browser;
  extension: ExtensionHarness;
  evidence: Evidence;
  prompt: keyof typeof PROMPT_PATHS;
  viewport?: { width: number; height: number };
  beforeLoadScript?: string;
  capture: () => Promise<void>;
}): Promise<void> {
  if (!evidence.enabled) return;
  const previous = (await browser.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }))) as { width: number; height: number };
  const script =
    beforeLoadScript ??
    (prompt === "auto-update" || prompt === "video-transcription"
      ? NEED_CLICK_FOR_PERMISSION
      : undefined);
  const tab = await extension.openNewPage(
    browser,
    PROMPT_PATHS[prompt],
    script ? { beforeLoadScript: script } : undefined,
  );
  try {
    const target =
      viewport ?? (previous.width > PROMPT_SIZE.width ? PROMPT_SIZE : null);
    if (target) await browser.setViewport(target);
    await capture();
  } finally {
    await tab.close();
    await browser.setViewport(previous);
  }
}
