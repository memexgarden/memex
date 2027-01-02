import {
  calculateSha256Base64,
  calculateSha256Hex,
} from "~/features/core/utils/sha256";
import type {
  MobileContentScriptFetchResponse,
  MobileContentScriptServiceDeps,
  MobileContentScriptServiceInterface,
} from "./types";

/**
 * Settles with the native result from inside a React Native scheduler task.
 * expo-crypto runs on Expo Modules v2, whose Android scheduler resumes
 * JavaScript through the raw JS queue (`ReactContext.runOnJSQueueThread`), not
 * React Native's runtime scheduler. Code after such an `await` then runs
 * outside a scheduler task, so React Native skips its "update the rendering"
 * step: a view command it sends, such as a WebView `injectJavaScript`, waits
 * until some unrelated later task. A timer callback is such a task.
 */
function settleInReactNativeTask<T>(result: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    result.then(
      (value) => setTimeout(() => resolve(value), 0),
      (error: unknown) => setTimeout(() => reject(error), 0),
    );
  });
}

export class MobileContentScriptService implements MobileContentScriptServiceInterface {
  private crypto: ReturnType<MobileContentScriptServiceDeps["loadCrypto"]> =
    null;
  private hasLoadedCrypto = false;

  constructor(private readonly deps: MobileContentScriptServiceDeps) {}

  fetch(
    url: string,
    init?: { cache?: "no-store"; signal?: AbortSignal },
  ): Promise<MobileContentScriptFetchResponse> {
    return this.deps.fetch(url, init);
  }

  /** Large payloads (multi-MB downloads) hash natively, off the JS thread. */
  async calculateSha256(
    value: string,
    encoding: "hex" | "base64",
  ): Promise<string> {
    const crypto = this.getCrypto();
    if (!crypto) {
      return encoding === "hex"
        ? calculateSha256Hex(value)
        : calculateSha256Base64(value);
    }
    return settleInReactNativeTask(
      crypto.digestStringAsync(crypto.CryptoDigestAlgorithm.SHA256, value, {
        encoding:
          encoding === "hex"
            ? crypto.CryptoEncoding.HEX
            : crypto.CryptoEncoding.BASE64,
      }),
    );
  }

  private getCrypto() {
    if (!this.hasLoadedCrypto) {
      this.crypto = this.deps.loadCrypto();
      this.hasLoadedCrypto = true;
    }
    return this.crypto;
  }
}
