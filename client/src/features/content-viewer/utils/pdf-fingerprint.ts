import { Effect } from "effect";
import type { CryptoServiceInterface } from "@app/common/features/core/services/types";

function bytesToHex(bytes: Uint8Array): string {
  let output = "";
  for (const byte of bytes) {
    output += byte.toString(16).padStart(2, "0");
  }
  return output;
}

/**
 * Computes lowercase SHA-256 hex matching server `hashPdfBytes` via Web Crypto.
 * Returns null when Web Crypto is unavailable (for example plain HTTP on a
 * non-localhost address).
 */
export function hashPdfBytesHex(
  bytes: Uint8Array,
  crypto: CryptoServiceInterface,
): Effect.Effect<string | null> {
  return Effect.suspend(() => {
    const buffer =
      bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : bytes.slice().buffer;
    return Effect.tryPromise({
      try: () => crypto.digest("SHA-256", buffer),
      catch: (error) => error,
    }).pipe(
      Effect.map((digest) => bytesToHex(new Uint8Array(digest))),
      Effect.catch(() => Effect.succeed(null)),
    );
  });
}
