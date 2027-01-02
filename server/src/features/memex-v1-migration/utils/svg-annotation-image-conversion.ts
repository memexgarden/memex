import type { Effect } from "effect";
import sharp from "sharp";
import { attempt } from "../../core/utils/attempt";

const MAX_PIXELS = 16_800_000;

/** V1 can name another type for a drawing, so its bytes decide. */
export function isSvg(bytes: Uint8Array): boolean {
  const start = Buffer.from(bytes.subarray(0, 4_096)).toString("utf8");
  return /<svg[\s>]/i.test(start);
}

/** V2 stores no SVG, because an SVG can hold scripts. */
export function convertSvgToWebp(
  bytes: Uint8Array,
): Effect.Effect<Uint8Array, unknown> {
  return attempt(() =>
    sharp(bytes, { limitInputPixels: MAX_PIXELS }).webp().toBuffer(),
  );
}
