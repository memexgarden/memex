import { Effect } from "effect";
import type { ObjectStorageAccess } from "../../object-storage/types";

// PDF sources and other page objects in Memex object storage.
export class PageInteractionsObjectStorage {
  constructor(private readonly deps: ObjectStorageAccess) {}

  async createSignedUploadUrl(params: {
    bucket: string;
    path: string;
    upsert?: boolean;
  }): Promise<{ signedUrl: string; token: string } | null> {
    const { data, error } = await this.deps.objectStorage.createSignedUploadUrl(
      {
        bucket: params.bucket,
        path: params.path,
        upsert: params.upsert ?? false,
      },
    );

    if (error) throw error;
    return data?.signedUrl && data.token
      ? { signedUrl: data.signedUrl, token: data.token }
      : null;
  }

  /** Null when the object does not exist. */
  createSignedUrl(params: {
    bucket: string;
    path: string;
    expiresIn: number;
  }): Effect.Effect<string | null, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { data, error } = yield* Effect.tryPromise({
        try: (signal) =>
          this.deps.openObjectReads(signal).createSignedUrl({
            bucket: params.bucket,
            path: params.path,
            expiresIn: params.expiresIn,
          }),
        catch: (cause) => cause,
      });
      if (!error) return data.signedUrl;
      return error.status === 404 ? null : yield* Effect.fail(error);
    });
  }

  async uploadStorageObject(params: {
    bucket: string;
    path: string;
    body: ArrayBuffer | Blob | Uint8Array;
    contentType: string;
    upsert?: boolean;
  }): Promise<void> {
    const { error } = await this.deps.objectStorage.upload({
      bucket: params.bucket,
      path: params.path,
      body: params.body,
      contentType: params.contentType,
      upsert: params.upsert,
    });

    if (error) throw error;
  }
}
