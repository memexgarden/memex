import { generateKeyPairSync } from "node:crypto";
import {
  MEMEX_V1_FIREBASE_PROJECT_ID,
  type MemexV1SourceCollection,
} from "./contracts";

type Reply = { status?: number; body?: BodyInit | null; type?: string };

/**
 * Holds the V1 Firestore documents in memory and answers the requests to V1
 * and to the outside services from them, so a test can run the real import.
 */
export class TestMigrationBackend {
  readonly documents = new Map<MemexV1SourceCollection, unknown[]>();
  readonly requests: Array<{ method: string; url: string }> = [];
  readonly routes = new Map<string, () => Reply | Promise<Reply>>();
  readonly serviceAccountJson = JSON.stringify({
    project_id: MEMEX_V1_FIREBASE_PROJECT_ID,
    client_email: `migration@${MEMEX_V1_FIREBASE_PROJECT_ID}.iam.gserviceaccount.com`,
    private_key: generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    }).privateKey,
  });

  addDocument(
    collection: MemexV1SourceCollection,
    id: string,
    data: Record<string, string | number | boolean>,
  ): void {
    const documents = this.documents.get(collection) ?? [];
    this.documents.set(collection, documents);
    documents.push({
      name: `${collection}/objects/${id}`,
      createTime: "2024-01-02T03:04:05.000Z",
      updateTime: "2024-01-02T03:04:05.000Z",
      fields: Object.fromEntries(
        Object.entries(data).map(([key, value]) => [
          key,
          typeof value === "string"
            ? { stringValue: value }
            : typeof value === "number"
              ? { integerValue: String(value) }
              : { booleanValue: value },
        ]),
      ),
    });
  }

  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    this.requests.push({ method: request.method, url: request.url });
    for (const [prefix, route] of this.routes) {
      if (!request.url.startsWith(prefix)) continue;
      const reply = await route();
      return new Response(reply.body ?? null, {
        status: reply.status ?? 200,
        headers: { "content-type": reply.type ?? "application/json" },
      });
    }
    if (url.hostname === "oauth2.googleapis.com")
      return Response.json({ access_token: "access" });
    if (url.hostname === "identitytoolkit.googleapis.com")
      return Response.json({ idToken: "identity", expiresIn: "3600" });
    if (url.hostname === "firestore.googleapis.com") {
      // Firestore may answer with an empty page that names a next page.
      if (!url.searchParams.has("pageToken"))
        return Response.json({ nextPageToken: "next" });
      const collection = url.pathname.split("/").at(-3);
      return Response.json({
        documents:
          this.documents.get(collection as MemexV1SourceCollection) ?? [],
      });
    }
    throw new Error(`Unexpected request: ${request.url}`);
  };

  /** Carries every request. A test can send some of them to the test stack. */
  transport: typeof globalThis.fetch = this.fetch;
}
