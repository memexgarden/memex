import type { Device } from "@e2e-dev/mobile";
import type { Screen } from "e2e";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appId, platform } from "../../mobile/fixtures.ts";
import { SavedScreenPageObject } from "./saved-screen-page-object.ts";

const APP_GROUP = "group.garden.memex.go";
const SHARE_KEY = "memexShareKey";

/**
 * Hands a link to Memex as the system's share does, without a browser and a
 * share sheet. For tests of what comes after a share. The tests of the share
 * itself use `BrowserSharePageObject`.
 */
export class DirectSharePageObject {
  readonly #screen: Screen;
  readonly #device: Device;

  constructor(screen: Screen, device: Device) {
    this.#screen = screen;
    this.#device = device;
  }

  async shareLink(url: string): Promise<void> {
    // Another app is in front when someone shares. Memex must also be in the
    // background before the link is stored: when it leaves the foreground, it
    // clears the stored link of an earlier share.
    await this.#device.home();
    if (platform === "ios") await this.#shareOnIos(url);
    else this.#shareOnAndroid(url);
    await this.#device.openApp(appId);
  }

  /**
   * The same two steps as the share extension of `expo-share-intent`
   * (`ShareExtensionViewController.swift`): it stores the link in the app
   * group and opens the app with the key of that value.
   */
  async #shareOnIos(url: string): Promise<void> {
    const { deviceId } = this.#device.unstable_raw;
    const simctl = (...args: string[]) =>
      execFileSync("xcrun", ["simctl", ...args], {
        encoding: "utf8",
        timeout: 30_000,
      }).trim();
    const container = simctl("get_app_container", deviceId, appId, APP_GROUP);
    const links = JSON.stringify([{ url, meta: "" }]);
    simctl(
      "spawn",
      deviceId,
      "defaults",
      "write",
      `${container}/Library/Preferences/${APP_GROUP}`,
      SHARE_KEY,
      "-data",
      Buffer.from(links).toString("hex"),
    );
    await this.#device.openLink(
      `memex://dataUrl=${SHARE_KEY}?nonce=${randomUUID()}#weburl`,
    );
    // iOS asks "Open in “Memex”?" for a link that no app sent. It can stop
    // asking after the first time.
    const open = this.#screen.getByRole("button", {
      name: "Open",
      exact: true,
    });
    await open
      .or(new SavedScreenPageObject(this.#screen).savedHeading)
      .first()
      .waitFor({ state: "visible", timeout: 30_000 });
    if (await open.isVisible()) await open.tap();
  }

  /** The message that Chrome's share sheet sends to the chosen app. */
  #shareOnAndroid(url: string): void {
    execFileSync(
      "adb",
      [
        "-s",
        this.#device.unstable_raw.deviceId,
        "shell",
        ..."am start -W -a android.intent.action.SEND -t text/plain".split(" "),
        "-p",
        appId,
        "--es",
        "android.intent.extra.TEXT",
        `'${url}'`,
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
  }
}
