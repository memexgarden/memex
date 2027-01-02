import { Effect } from "effect";
import { combineSignals } from "@app/common/features/core/utils/combine-signals";
import { attempt } from "../../core/utils/attempt";
import { signS3GetRequest, type S3Key } from "../utils/sign-s3-get-request";

export type MemexV1PdfStorageConfig = S3Key & {
  /** The S3 address of the account, followed by the name of the bucket. */
  bucketUrl: string;
};

/**
 * The Cloudflare R2 bucket with the PDFs that users uploaded to V1. Its key can
 * read each of them, so the caller must check who uploaded the file.
 */
export class MemexV1PdfStorage {
  private readonly bucketUrl: URL;

  constructor(private readonly deps: MemexV1PdfStorageConfig) {
    this.bucketUrl = new URL(`${deps.bucketUrl.replace(/\/+$/, "")}/`);
  }

  read(uploadId: string): Effect.Effect<Uint8Array, unknown> {
    return Effect.gen({ self: this }, function* () {
      // The ID comes from the user's library and must stay one path segment.
      if (!/^[\w-]{1,256}$/.test(uploadId)) {
        return yield* Effect.fail(new Error("Invalid V1 PDF upload ID"));
      }
      const url = new URL(uploadId, this.bucketUrl);
      const bytes = yield* attempt(async (signal) => {
        const response = await fetch(url, {
          headers: signS3GetRequest({
            url,
            key: this.deps,
            // The only region of R2.
            region: "auto",
            now: new Date(),
          }),
          signal: combineSignals(signal, AbortSignal.timeout(120_000)),
        });
        if (response.status === 404) {
          throw new Error("V1 does not have the file of this PDF");
        }
        if (!response.ok) {
          throw new Error(`V1 PDF download failed (${response.status})`);
        }
        return new Uint8Array(await response.arrayBuffer());
      });
      if (!bytes.length) {
        return yield* Effect.fail(new Error("V1 stored PDF is empty"));
      }
      if (!Buffer.from(bytes.subarray(0, 1_024)).includes("%PDF-")) {
        return yield* Effect.fail(
          new Error("V1 stored PDF has an invalid PDF signature"),
        );
      }
      return bytes;
    });
  }
}
