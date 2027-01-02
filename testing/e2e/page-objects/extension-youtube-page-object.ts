import type { Browser } from "@e2e-dev/web";
import type { Locator, Screen } from "e2e";
import {
  followPageElement,
  type FollowedPageElement,
} from "./followed-page-element.ts";

/**
 * A video page of YouTube, or of its stand-in, with the action bar the extension puts under
 * the player ("Add Note", "Snapshot", "Summarize", "Transcript", playback
 * speed), plus the transcript the bar opens in the extension's sidebar.
 *
 * The bar is mounted into YouTube's page in the extension's own container
 * `#memex-youtube-interface` (its one CSS anchor, like the in-page UI host);
 * everything inside it is located by role and name. Never asserts.
 */
export class ExtensionYoutubePageObject {
  readonly actionBar: Locator;
  readonly logo: Locator;
  readonly saveVideo: Locator;
  readonly toolbarSettings: Locator;
  readonly toolbarMenu: Locator;
  readonly hideToolbar: Locator;
  readonly disableToolbar: Locator;
  readonly playerTime: Locator;
  readonly play: Locator;
  readonly timeline: Locator;
  readonly timestamp: Locator;
  readonly rangeStart: Locator;
  readonly rangeEnd: Locator;
  /** "Add Note" with the current timestamp in its name. */
  readonly addNote: Locator;
  readonly snapshot: Locator;
  readonly summarize: Locator;
  readonly transcript: Locator;
  readonly playbackSpeed: Locator;
  readonly increaseSpeed: Locator;
  readonly decreaseSpeed: Locator;
  /** YouTube's own cookie consent dialog (shown to signed-out EU visitors). */
  readonly rejectCookies: Locator;
  /** YouTube's own title of the open video, under the player. */
  readonly videoTitle: Locator;
  /**
   * The videos that YouTube suggests beside the player, or finds in a search.
   * A link ends with the length of its video, which leaves out Shorts, mixes
   * and live streams.
   */
  readonly suggestedVideos: Locator;
  /** The transcript in the extension sidebar. */
  readonly searchTranscript: Locator;
  /** Transcript segments: each one seeks the video to its start. */
  readonly transcriptSegments: Locator;
  /** What the transcript view shows when loading it failed. */
  readonly transcriptNotLoaded: Locator;

  constructor(
    screen: Screen,
    private readonly browser: Browser,
    inPage: Locator,
  ) {
    this.actionBar = browser.locator("#memex-youtube-interface");
    this.logo = this.actionBar.getByRole("img", { name: "Memex", exact: true });
    this.saveVideo = this.actionBar.getByRole("button", {
      name: /^(Save Video|Saved)$/,
    });
    this.toolbarSettings = this.actionBar.getByRole(
      "button",
      "Toolbar settings",
    );
    this.toolbarMenu = screen.getByRole("menu", "Toolbar settings");
    this.hideToolbar = this.toolbarMenu.getByRole("menuitem", "Hide toolbar");
    this.disableToolbar = this.toolbarMenu.getByRole(
      "menuitem",
      "Disable toolbar",
    );
    this.playerTime = screen.getByRole("slider", "Seek slider");
    this.play = screen.getByRole("button", { name: "Play (k)", exact: true });
    this.timeline = this.actionBar.getByLabel("Video timeline");
    this.timestamp = this.actionBar.getByRole("slider", "Timestamp");
    this.rangeStart = this.actionBar.getByRole("slider", "Range start");
    this.rangeEnd = this.actionBar.getByRole("slider", "Range end");
    this.addNote = this.actionBar.getByRole("button", { name: /^Add Note/ });
    this.snapshot = this.actionBar.getByRole("button", {
      name: /^Snapshot/,
    });
    this.summarize = this.actionBar.getByRole("button", {
      name: /^Summarize/,
    });
    this.transcript = this.actionBar.getByRole("button", {
      name: "Transcript",
      exact: true,
    });
    this.playbackSpeed = this.actionBar.getByLabel(/^Playback speed: /);
    this.increaseSpeed = this.actionBar.getByRole("button", "Increase speed");
    this.decreaseSpeed = this.actionBar.getByRole("button", "Decrease speed");
    // The consent dialog names its button by its aria-label ("Reject
    // the use of cookies and other data for the purposes described"),
    // the consent page by its text ("Reject all").
    this.rejectCookies = screen
      .getByRole("button", {
        name: /^Reject (all$|the use of cookies)/i,
      })
      .first();
    this.videoTitle = screen.getByRole("heading", { level: 1 }).first();
    this.suggestedVideos = screen.getByRole("link", {
      name: /\S \d+ (?:second|minute|hour)s?(?:, \d+ (?:second|minute)s?)?$/,
    });
    this.searchTranscript = inPage.getByRole("searchbox", "Search transcript");
    this.transcriptSegments = inPage.getByRole("button", {
      name: /^Seek to /,
    });
    this.transcriptNotLoaded = inPage.getByText("Transcript not loaded", {
      exact: true,
    });
  }

  /**
   * Opens a suggested video with the keyboard, because an open sidebar can lie
   * over the suggestions. YouTube changes the address at once and the title
   * later, both without a page load. Gives the id of the video.
   */
  async openSuggestedVideo(): Promise<string> {
    const suggestion = this.suggestedVideos.first();
    await suggestion.waitFor({ state: "visible" });
    const href = await suggestion.getAttribute("href");
    const videoId =
      href && new URL(href, "https://www.youtube.com").searchParams.get("v");
    if (!videoId) throw new Error(`The suggestion has no video: ${href}`);
    await suggestion.press("Enter");
    await this.waitForVideo(videoId);
    return videoId;
  }

  /** Waits for the address only: YouTube can still show the earlier title. */
  async waitForVideo(videoId: string): Promise<void> {
    await this.browser.waitForURL(new RegExp(`[?&]v=${videoId}(?:&|$)`));
  }

  async selectMiddleHalf() {
    await this.timeline.hover();
    // The timeline takes no drag until the length of the video is known.
    await this.actionBar
      .getByRole("slider", { name: "Timestamp", disabled: false })
      .waitFor({ state: "visible" });
    const box = await this.timeline.boundingBox();
    if (!box) throw new Error("The video timeline has no box");
    const mouse = this.browser.mouse;
    const y = box.y + box.height / 2;
    await mouse.move(box.x + box.width * 0.75, y);
    await mouse.down();
    await mouse.move(box.x + box.width / 2, y);
    await mouse.move(box.x + box.width * 0.25, y);
    await mouse.up();
  }

  async leaveToolbar() {
    const box = await this.actionBar.boundingBox();
    if (!box) throw new Error("The YouTube toolbar has no box");
    await this.browser.mouse.move(box.x + box.width / 2, box.y - 30);
  }

  /** Follows the bar that is on the page now. */
  followActionBar(): Promise<FollowedPageElement> {
    return followPageElement(this.browser, "#memex-youtube-interface");
  }

  /**
   * Waits until the transcript shows its first segment or fails to load,
   * whichever comes first, and throws with the shown error in the second
   * case (a blocked provider fails in seconds, not at the timeout).
   */
  async waitForTranscript(timeoutMs: number): Promise<void> {
    await this.transcriptSegments
      .first()
      .or(this.transcriptNotLoaded)
      .first()
      .waitFor({ state: "visible", timeout: timeoutMs });
    if (await this.transcriptNotLoaded.isVisible()) {
      // The reason shown under it is in the attempt's trace.md screen.
      throw new Error(
        'The transcript view shows "Transcript not loaded" instead of segments',
      );
    }
  }

  /**
   * Declines YouTube's cookie dialog the way a person does, when YouTube
   * shows it (it covers the page and the extension's bar).
   */
  async declineCookiesIfAsked(): Promise<void> {
    await handleYouTubeConsent(this.rejectCookies, this.addNote);
  }
}

async function handleYouTubeConsent(
  reject: Locator,
  control: Locator,
): Promise<void> {
  await reject.or(control).first().waitFor({ state: "visible" });
  if (!(await reject.isVisible())) {
    // A late dialog can cover an already visible control. Hover checks that
    // the control receives pointer events without activating it. It also waits
    // until the page, which still loads, stops moving the control.
    try {
      await control.hover({ timeout: 5_000 });
    } catch (error) {
      if (!(await reject.isVisible())) throw error;
    }
  }
  if (await reject.isVisible()) {
    await reject.tap();
    await reject.waitFor({ state: "hidden" });
    await control.waitFor({ state: "visible" });
  }
}
