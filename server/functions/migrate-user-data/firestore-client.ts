import {
  decodeRunQueryCursor,
  encodeRunQueryCursor,
  parseRunQueryCursorValue,
  toFirestoreBoundaryValue,
} from "./firestore-query-cursor.ts";
import {
  decodeFirestoreFields,
  extractDocumentId,
  extractDocumentPath,
  toEpochMs,
} from "./firestore-values.ts";
import type {
  FirestoreDoc,
  FirestoreUserData,
  ServiceAccount,
} from "./types.ts";

export type FirestoreClientLike = {
  getDocument(path: string): Promise<FirestoreDoc | null>;
  listCollectionDocs(path: string): Promise<FirestoreDoc[]>;
  listCollectionDocsPage(
    path: string,
    options?: { pageSize?: number; pageToken?: string | null },
  ): Promise<{ docs: FirestoreDoc[]; nextPageToken: string | null }>;
  listCollectionDocsPageByTimeWindow(
    path: string,
    options: {
      pageSize?: number;
      pageToken?: string | null;
      sinceMs?: number | null;
      cutoffMs?: number | null;
      timestampField?: "updatedAt" | "createdAt";
    },
  ): Promise<{ docs: FirestoreDoc[]; nextPageToken: string | null }>;
  listCollectionIds(documentPath: string): Promise<string[]>;
};

const YOUTUBE_SHARED_TRANSCRIPT_COLLECTION_NAMES = [
  "youtubeTranscriptsAndSummaries",
  "YouTubetranscriptsandsummaries",
];

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes =
    typeof input === "string" ? new TextEncoder().encode(input) : input;
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const base64 = pem
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replaceAll(/\s+/g, "");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function isTransientStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status < 600);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffDelayMs(attempt: number): number {
  const base = 300 * 2 ** (attempt - 1);
  const jitter = Math.floor(Math.random() * 200);
  return Math.min(base + jitter, 5_000);
}

const scope =
  "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/devstorage.read_only";

export async function createGoogleAccessToken(
  sa: ServiceAccount,
): Promise<string> {
  const nowSeconds = Math.floor(Date.now() / 1000);

  const header = {
    alg: "RS256",
    typ: "JWT",
  };
  const payload = {
    iss: sa.clientEmail,
    scope,
    aud: "https://oauth2.googleapis.com/token",
    iat: nowSeconds,
    exp: nowSeconds + 3600,
  };

  const unsignedToken = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(
    JSON.stringify(payload),
  )}`;

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.privateKey),
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsignedToken),
  );

  const assertion = `${unsignedToken}.${base64UrlEncode(
    new Uint8Array(signature),
  )}`;

  let lastError = "unknown";
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });

    if (response.ok) {
      const json = (await response.json()) as { access_token?: string };
      if (!json.access_token) {
        throw new Error("Google token response missing access_token");
      }
      return json.access_token;
    }

    const text = await response.text();
    lastError = `HTTP ${response.status}: ${text}`;
    if (!isTransientStatus(response.status) || attempt === 5) {
      break;
    }
    await sleep(backoffDelayMs(attempt));
  }

  throw new Error(`Failed to exchange Google access token: ${lastError}`);
}

export function getServiceAccountFromEnv(): ServiceAccount {
  const inline = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (inline) {
    const parsed = JSON.parse(inline) as {
      project_id?: string;
      client_email?: string;
      private_key?: string;
    };
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
      throw new Error(
        "FIREBASE_SERVICE_ACCOUNT_JSON is missing project_id/client_email/private_key",
      );
    }
    return {
      projectId: parsed.project_id,
      clientEmail: parsed.client_email,
      privateKey: parsed.private_key,
    };
  }

  const projectId =
    process.env.FIREBASE_PROJECT_ID ?? process.env.GCP_PROJECT_ID ?? "";
  const clientEmail =
    process.env.FIREBASE_CLIENT_EMAIL ?? process.env.GCP_CLIENT_EMAIL ?? "";
  const privateKeyRaw =
    process.env.FIREBASE_PRIVATE_KEY ?? process.env.GCP_PRIVATE_KEY ?? "";

  if (!projectId || !clientEmail || !privateKeyRaw) {
    throw new Error(
      "Missing Firestore credentials. Set FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_PROJECT_ID/FIREBASE_CLIENT_EMAIL/FIREBASE_PRIVATE_KEY",
    );
  }

  return {
    projectId,
    clientEmail,
    privateKey: privateKeyRaw.replaceAll("\\n", "\n"),
  };
}

export class FirestoreRestClient implements FirestoreClientLike {
  private readonly baseUrl: string;
  private accessToken: string | null = null;
  private tokenCreatedAt = 0;

  constructor(private readonly sa: ServiceAccount) {
    this.baseUrl = `https://firestore.googleapis.com/v1/projects/${sa.projectId}/databases/(default)`;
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

  private async requestJson<T>(
    path: string,
    init?: RequestInit & { bodyJson?: unknown },
  ): Promise<T> {
    const token = await this.getAccessToken();
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Bearer ${token}`);
    if (init?.bodyJson !== undefined) {
      headers.set("Content-Type", "application/json");
    }

    const url = `${this.baseUrl}${path}`;
    let lastError = "unknown";

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const response = await fetch(url, {
        ...init,
        headers,
        body:
          init?.bodyJson !== undefined
            ? JSON.stringify(init.bodyJson)
            : init?.body,
      });

      if (response.status === 404) {
        throw new Error("NOT_FOUND");
      }

      if (response.ok) {
        return (await response.json()) as T;
      }

      const text = await response.text();
      lastError = `Firestore API error (${response.status}): ${text}`;
      if (!isTransientStatus(response.status) || attempt === 4) {
        break;
      }
      await sleep(backoffDelayMs(attempt));
    }

    throw new Error(lastError);
  }

  async getDocument(path: string): Promise<FirestoreDoc | null> {
    try {
      const encodedPath = encodeURI(path);
      const json = await this.requestJson<{
        name: string;
        fields?: Record<string, Record<string, unknown>>;
        createTime?: string;
        updateTime?: string;
      }>(`/documents/${encodedPath}`, { method: "GET" });

      return {
        id: extractDocumentId(path),
        path,
        data: decodeFirestoreFields(json.fields ?? {}),
        createTime: json.createTime,
        updateTime: json.updateTime,
      };
    } catch (error) {
      if (error instanceof Error && error.message === "NOT_FOUND") {
        return null;
      }
      throw error;
    }
  }

  async listCollectionDocsPage(
    collectionPath: string,
    options?: {
      pageSize?: number;
      pageToken?: string | null;
    },
  ): Promise<{ docs: FirestoreDoc[]; nextPageToken: string | null }> {
    const pageSize = Math.max(1, Math.min(options?.pageSize ?? 100, 500));
    const search = new URLSearchParams({ pageSize: String(pageSize) });
    if (options?.pageToken) {
      search.set("pageToken", options.pageToken);
    }
    const encodedPath = encodeURI(collectionPath);
    try {
      const json = await this.requestJson<{
        documents?: Array<{
          name: string;
          fields?: Record<string, Record<string, unknown>>;
          createTime?: string;
          updateTime?: string;
        }>;
        nextPageToken?: string;
      }>(`/documents/${encodedPath}?${search.toString()}`, {
        method: "GET",
      });

      const docs = (json.documents ?? []).map((doc) => {
        const path = extractDocumentPath(doc.name, this.sa.projectId);
        return {
          id: extractDocumentId(path),
          path,
          data: decodeFirestoreFields(doc.fields ?? {}),
          createTime: doc.createTime,
          updateTime: doc.updateTime,
        };
      });
      return {
        docs,
        nextPageToken: json.nextPageToken ?? null,
      };
    } catch (error) {
      if (error instanceof Error && error.message === "NOT_FOUND") {
        return { docs: [], nextPageToken: null };
      }
      throw error;
    }
  }

  async listCollectionDocsPageByTimeWindow(
    collectionPath: string,
    options: {
      pageSize?: number;
      pageToken?: string | null;
      sinceMs?: number | null;
      cutoffMs?: number | null;
      timestampField?: "updatedAt" | "createdAt";
    },
  ): Promise<{ docs: FirestoreDoc[]; nextPageToken: string | null }> {
    const pageSize = Math.max(1, Math.min(options.pageSize ?? 100, 500));
    const timestampField = options.timestampField ?? "updatedAt";
    const sinceMs = toEpochMs(options.sinceMs);
    const cutoffMs = toEpochMs(options.cutoffMs);
    if (sinceMs == null && cutoffMs == null) {
      return this.listCollectionDocsPage(collectionPath, {
        pageSize,
        pageToken: options.pageToken,
      });
    }

    const segments = collectionPath.split("/").filter(Boolean);
    if (segments.length < 2) {
      return this.listCollectionDocsPage(collectionPath, {
        pageSize,
        pageToken: options.pageToken,
      });
    }
    const collectionId = segments[segments.length - 1];
    const parentPath = segments.slice(0, -1).join("/");

    const filters: Array<Record<string, unknown>> = [];
    if (sinceMs != null) {
      filters.push({
        fieldFilter: {
          field: { fieldPath: timestampField },
          op: "GREATER_THAN",
          value: toFirestoreBoundaryValue(timestampField, sinceMs),
        },
      });
    }
    if (cutoffMs != null) {
      filters.push({
        fieldFilter: {
          field: { fieldPath: timestampField },
          op: "LESS_THAN_OR_EQUAL",
          value: toFirestoreBoundaryValue(timestampField, cutoffMs),
        },
      });
    }

    const cursor = decodeRunQueryCursor(options.pageToken, timestampField);
    const query: Record<string, unknown> = {
      from: [{ collectionId }],
      limit: pageSize,
      orderBy: [
        {
          field: { fieldPath: timestampField },
          direction: "ASCENDING",
        },
        {
          field: { fieldPath: "__name__" },
          direction: "ASCENDING",
        },
      ],
    };
    if (filters.length === 1) {
      query.where = filters[0];
    }
    if (filters.length > 1) {
      query.where = {
        compositeFilter: {
          op: "AND",
          filters,
        },
      };
    }
    if (cursor) {
      query.startAt = {
        before: false,
        values: [
          "value" in cursor
            ? cursor.value
            : toFirestoreBoundaryValue(timestampField, cursor.tsMs),
          {
            referenceValue: `projects/${this.sa.projectId}/databases/(default)/documents/${cursor.docPath}`,
          },
        ],
      };
    }

    const encodedParent = encodeURI(parentPath);
    const runQueryPath = encodedParent
      ? `/documents/${encodedParent}:runQuery`
      : "/documents:runQuery";
    const rows = await this.requestJson<
      Array<{
        document?: {
          name: string;
          fields?: Record<string, Record<string, unknown>>;
          createTime?: string;
          updateTime?: string;
        };
      }>
    >(runQueryPath, {
      method: "POST",
      bodyJson: {
        structuredQuery: query,
      },
    });

    const docs: FirestoreDoc[] = [];
    let lastCursorValue: Record<string, unknown> | undefined;
    for (const row of rows ?? []) {
      if (!row.document?.name) {
        continue;
      }
      const path = extractDocumentPath(row.document.name, this.sa.projectId);
      docs.push({
        id: extractDocumentId(path),
        path,
        data: decodeFirestoreFields(row.document.fields ?? {}),
        createTime: row.document.createTime,
        updateTime: row.document.updateTime,
      });
      lastCursorValue = row.document.fields?.[timestampField];
    }

    let nextPageToken: string | null = null;
    if (docs.length === pageSize) {
      const lastDoc = docs[docs.length - 1];
      const value = parseRunQueryCursorValue(lastCursorValue);
      if (!value) {
        throw new Error(
          `Firestore query returned an invalid ${timestampField} cursor`,
        );
      }
      nextPageToken = encodeRunQueryCursor({
        value,
        docPath: lastDoc.path,
      });
    }

    return {
      docs,
      nextPageToken,
    };
  }

  async listCollectionDocs(collectionPath: string): Promise<FirestoreDoc[]> {
    const results: FirestoreDoc[] = [];
    let pageToken: string | null = null;
    while (true) {
      const page = await this.listCollectionDocsPage(collectionPath, {
        pageSize: 500,
        pageToken,
      });
      results.push(...page.docs);
      if (!page.nextPageToken) {
        break;
      }
      pageToken = page.nextPageToken;
    }
    return results;
  }

  async listCollectionIds(documentPath: string): Promise<string[]> {
    try {
      const json = await this.requestJson<{ collectionIds?: string[] }>(
        `/documents/${encodeURI(documentPath)}:listCollectionIds`,
        {
          method: "POST",
          bodyJson: { pageSize: 200 },
        },
      );
      return json.collectionIds ?? [];
    } catch (error) {
      if (error instanceof Error && error.message === "NOT_FOUND") {
        return [];
      }
      throw error;
    }
  }
}

export async function readFirestoreUserData(
  firestore: FirestoreRestClient,
  userId: string,
): Promise<FirestoreUserData> {
  const userDocPath = `users/${userId}`;
  const userDoc = await firestore.getDocument(userDocPath);
  const collectionIds = await firestore.listCollectionIds(userDocPath);

  const unknownCollections = collectionIds.filter(
    (name) =>
      ![
        "contentEntities",
        "contentSourceEntities",
        "tags",
        "tagFolders",
        "aiChatThreads",
        "promptTemplates",
        "entitlements",
        "searchIndex",
      ].includes(name),
  );

  const [
    contentEntities,
    contentSourceEntities,
    tags,
    tagFolders,
    aiChatThreads,
    promptTemplates,
    entitlementsDoc,
  ] = await Promise.all([
    firestore.listCollectionDocs(`users/${userId}/contentEntities`),
    firestore.listCollectionDocs(`users/${userId}/contentSourceEntities`),
    firestore.listCollectionDocs(`users/${userId}/tags`),
    firestore.listCollectionDocs(`users/${userId}/tagFolders`),
    firestore.listCollectionDocs(`users/${userId}/aiChatThreads`),
    firestore.listCollectionDocs(`users/${userId}/promptTemplates`),
    firestore.getDocument(`users/${userId}/entitlements/current`),
  ]);

  const sharedDataYoutubeTranscriptLanguageDocs = (
    await Promise.all(
      contentEntities
        .filter((doc) => doc.data.type === "youtube")
        .flatMap((doc) =>
          YOUTUBE_SHARED_TRANSCRIPT_COLLECTION_NAMES.map((collectionName) =>
            firestore.listCollectionDocs(
              `sharedData/transcripts/${collectionName}/${doc.id}/languages`,
            ),
          ),
        ),
    )
  ).flat();

  const contentEntitiesWithEmbeddings = await Promise.all(
    contentEntities.map(async (doc) => ({
      ...doc,
      embeddings: await firestore.listCollectionDocs(
        `users/${userId}/contentEntities/${doc.id}/embeddings`,
      ),
    })),
  );

  const foldersWithMembers = await Promise.all(
    tagFolders.map(async (doc) => ({
      ...doc,
      folderMembers: await firestore.listCollectionDocs(
        `users/${userId}/tagFolders/${doc.id}/folderMembers`,
      ),
    })),
  );

  const aiChatThreadsWithMessages = await Promise.all(
    aiChatThreads.map(async (doc) => ({
      ...doc,
      messages: await firestore.listCollectionDocs(
        `users/${userId}/aiChatThreads/${doc.id}/messages`,
      ),
    })),
  );

  return {
    userDoc,
    entitlementsDoc,
    contentEntities: contentEntitiesWithEmbeddings,
    sharedDataYoutubeTranscriptLanguageDocs,
    contentSourceEntities,
    tags,
    tagFolders: foldersWithMembers,
    aiChatThreads: aiChatThreadsWithMessages,
    promptTemplates,
    unknownCollections,
  };
}
