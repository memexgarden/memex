import { execFileSync } from "node:child_process";
import type { Screen } from "e2e";
import { appId } from "../../mobile/fixtures.ts";

const MEDIA = "content://media/external/images/media";

function adbShell(...args: string[]): string {
  const serial = process.env.E2E_MOBILE_DEVICE_ID?.trim();
  return execFileSync(
    "adb",
    [...(serial ? ["-s", serial] : []), "shell", ...args],
    { encoding: "utf8", timeout: 10_000 },
  ).trim();
}

/**
 * Another Android app that shares an image, and Android's own list of apps to
 * share it with. No app on a new device can share a deleted photo, so the
 * device's shell sends the share.
 */
export class AndroidImageSharePageObject {
  readonly #screen: Screen;

  constructor(screen: Screen) {
    this.#screen = screen;
  }

  /** The process of the app under test. It changes when the app crashes. */
  appProcessId(): string {
    return adbShell("pidof", appId);
  }

  /** An image that every app on the device can open by its path. */
  createReadableFile(): string {
    const file = "/data/local/tmp/memex-readable-file.png";
    adbShell("screencap", "-p", file);
    adbShell("chmod", "644", file);
    return `file://${file}`;
  }

  /** A photo in the device's gallery, which names it by its address. */
  createPhoto(name: string): string {
    const file = `/sdcard/Pictures/${name}`;
    adbShell("mkdir", "-p", "/sdcard/Pictures");
    adbShell("screencap", "-p", file);
    adbShell(
      ..."content call --uri content://media --method scan_file".split(" "),
      "--arg",
      file,
    );
    const photos = adbShell(
      ...`content query --uri ${MEDIA} --projection _id:_display_name`.split(
        " ",
      ),
    );
    const row = photos.split("\n").find((line) => line.endsWith(`=${name}`));
    const id = row?.match(/_id=(\d+)/)?.[1];
    if (!id) throw new Error(`The gallery does not list ${name}.`);
    return `${MEDIA}/${id}`;
  }

  async shareToMemex(address: string): Promise<void> {
    adbShell(
      ..."am start -a android.intent.action.SEND -t image/png".split(" "),
      "--grant-read-uri-permission",
      "--eu",
      "android.intent.extra.STREAM",
      address,
    );
    const once = this.#screen.getByText("Just once", { exact: true });
    await once.waitFor({ state: "visible", timeout: 15_000 });
    // The list slides up and loads its apps after it opens, so a tap can miss.
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      try {
        await this.#selectMemex();
        await once.tap();
        await once.waitFor({ state: "hidden", timeout: 3_000 });
        return;
      } catch {
        if (!(await once.isVisible())) return;
      }
    }
    throw new Error("Android's list of apps did not close in 30 s.");
  }

  /** Android already selects the app of the previous share. */
  async #selectMemex(): Promise<void> {
    const selected = this.#screen.getByText("Share with Memex", {
      exact: true,
    });
    if (await selected.isVisible()) return;
    const target = this.#screen.getByText("Memex", { exact: true }).first();
    await this.#screen.scrollUntilVisible(target, { timeout: 5_000 });
    await target.tap();
  }
}
