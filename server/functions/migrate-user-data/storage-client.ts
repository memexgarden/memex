import { createGoogleAccessToken } from "./firestore-client.ts";
import type { ServiceAccount } from "./types.ts";

export type StorageObject = {
  name: string;
  size: string;
  updated: string;
  contentType?: string;
};

export type StorageClientLike = {
  listObjects(
    prefix: string,
    options?: { pageSize?: number; pageToken?: string | null },
  ): Promise<{ objects: StorageObject[]; nextPageToken: string | null }>;
  downloadObject(name: string): Promise<Uint8Array>;
};

export class StorageRestClient implements StorageClientLike {
  private readonly baseUrl: string;
  private accessToken: string | null = null;
  private tokenCreatedAt = 0;
  private readonly bucket: string;

  constructor(
    private readonly sa: ServiceAccount,
    bucket?: string,
  ) {
    this.bucket =
      bucket ??
      process.env.FIREBASE_STORAGE_BUCKET ??
      `${sa.projectId}.appspot.com`;
    this.baseUrl = `https://storage.googleapis.com/storage/v1/b/${this.bucket}/o`;
  }

  private async getAccessToken(): Promise<string> {
    const now = Date.now();
    if (this.accessToken && now - this.tokenCreatedAt < 50 * 60 * 1000) {
      return this.accessToken;
    }
    this.accessToken = await createGoogleAccessToken(this.sa);
    this.tokenCreatedAt = now;
    return this.accessToken;
  }

  async listObjects(
    prefix: string,
    options?: { pageSize?: number; pageToken?: string | null },
  ): Promise<{ objects: StorageObject[]; nextPageToken: string | null }> {
    const token = await this.getAccessToken();
    const search = new URLSearchParams({
      prefix,
      maxResults: String(options?.pageSize ?? 100),
    });
    if (options?.pageToken) {
      search.set("pageToken", options.pageToken);
    }

    const response = await fetch(`${this.baseUrl}?${search.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Storage API error (${response.status}): ${text}`);
    }

    const json = (await response.json()) as {
      items?: Array<{
        name: string;
        size: string;
        updated: string;
        contentType?: string;
      }>;
      nextPageToken?: string;
    };
    return {
      objects: (json.items ?? []).map((item) => ({
        name: item.name,
        size: item.size,
        updated: item.updated,
        contentType: item.contentType,
      })),
      nextPageToken: json.nextPageToken ?? null,
    };
  }

  async downloadObject(name: string): Promise<Uint8Array> {
    const token = await this.getAccessToken();
    const encodedName = encodeURIComponent(name);
    const response = await fetch(`${this.baseUrl}/${encodedName}?alt=media`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Storage API error (${response.status}): ${text}`);
    }

    return new Uint8Array(await response.arrayBuffer());
  }
}
