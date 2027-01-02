import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { withFolderLock } from "../../testing/e2e/scripts/folder-lock.mjs";
import { sha256 } from "./local-mobile-review-plan.mjs";

// Keep the device outside Android Studio's AVD directory. A snapshot of an
// existing emulator could include a developer's accounts or unsaved data.
export function reviewAvd({ sdk, arch = process.arch, home = homedir() }) {
  const abi = arch === "arm64" ? "arm64-v8a" : "x86_64";
  const image = `system-images/android-36/google_apis/${abi}/`;
  if (!existsSync(path.join(sdk, image, "system.img"))) return null;
  const version = sha256(
    "v1",
    sdk,
    image,
    ...[image, "emulator"].map((dir) =>
      readFileSync(path.join(sdk, dir, "source.properties"), "utf8"),
    ),
  ).slice(0, 16);
  const root = path.join(home, ".cache", "memex-mobile-avd", version);
  const name = "MemexReview";
  const dir = path.join(root, name + ".avd");
  const config = [
    "avd.ini.encoding=UTF-8",
    `image.sysdir.1=${image}`,
    `abi.type=${abi}`,
    `hw.cpu.arch=${arch === "arm64" ? "arm64" : abi}`,
    "tag.id=google_apis",
    "hw.lcd.width=1080",
    "hw.lcd.height=2400",
    "hw.lcd.density=420",
    "hw.ramSize=2G",
    "hw.keyboard=no",
    "disk.dataPartition.size=10G",
    "fastboot.forceFastBoot=yes",
    "",
  ].join("\n");
  return { root, name, dir, config };
}

/** @param {AbortSignal} [signal] */
export async function ensureQuickBoot(device, prepare, signal) {
  const { root, name, dir, config } = device;
  const ready = path.join(root, "ready");
  const snapshot = path.join(dir, "snapshots", "default_boot", "snapshot.pb");
  await withFolderLock(
    root + ".lock",
    async () => {
      if (existsSync(ready) && existsSync(snapshot)) return;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(
        path.join(root, name + ".ini"),
        `avd.ini.encoding=UTF-8\npath=${dir}\ntarget=android-36\n`,
      );
      writeFileSync(path.join(dir, "config.ini"), config);
      await prepare();
      if (!existsSync(snapshot))
        throw new Error("Android did not save the Quick Boot snapshot.");
      writeFileSync(ready, "");
    },
    { onWait: () => signal?.throwIfAborted() },
  );
}
