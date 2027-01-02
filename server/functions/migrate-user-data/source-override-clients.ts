import type { FirestoreClientLike } from "./firestore-client.ts";
import { toEpochMs } from "./firestore-values.ts";
import type { StorageClientLike, StorageObject } from "./storage-client.ts";
import type {
  FirestoreDoc,
  FirestoreUserData,
  MigrationSourceOverride,
  SourceOverrideDoc,
} from "./types.ts";

export class StorageOverrideClient implements StorageClientLike {
  constructor(private readonly _userId: string) {}

  listObjects(
    _prefix: string,
    _options?: { pageSize?: number; pageToken?: string | null },
  ): Promise<{ objects: StorageObject[]; nextPageToken: string | null }> {
    return Promise.resolve({ objects: [], nextPageToken: null });
  }

  downloadObject(_name: string): Promise<Uint8Array> {
    throw new Error("downloadObject not implemented in StorageOverrideClient");
  }
}

export class FirestoreOverrideClient implements FirestoreClientLike {
  private readonly docByPath = new Map<string, FirestoreDoc>();
  private readonly docsByCollectionPath = new Map<string, FirestoreDoc[]>();

  constructor(userId: string, override: MigrationSourceOverride) {
    const source = buildFirestoreDataFromOverride(userId, override);
    const addDoc = (doc: FirestoreDoc) => {
      this.docByPath.set(doc.path, doc);
      const collectionPath = doc.path.split("/").slice(0, -1).join("/");
      const existing = this.docsByCollectionPath.get(collectionPath) ?? [];
      existing.push(doc);
      this.docsByCollectionPath.set(collectionPath, existing);
    };

    if (source.userDoc) addDoc(source.userDoc);
    if (source.entitlementsDoc) addDoc(source.entitlementsDoc);

    for (const doc of source.contentEntities) {
      addDoc(doc);
      for (const embeddingDoc of doc.embeddings) {
        addDoc(embeddingDoc);
      }
    }
    for (const doc of source.sharedDataYoutubeTranscriptLanguageDocs)
      addDoc(doc);
    for (const doc of source.contentSourceEntities) addDoc(doc);
    for (const doc of source.tags) addDoc(doc);
    for (const doc of source.tagFolders) {
      addDoc(doc);
      for (const memberDoc of doc.folderMembers) addDoc(memberDoc);
    }
    for (const doc of source.aiChatThreads) {
      addDoc(doc);
      for (const messageDoc of doc.messages) addDoc(messageDoc);
    }
    for (const doc of source.promptTemplates) addDoc(doc);

    for (const [collectionPath, docs] of this.docsByCollectionPath.entries()) {
      docs.sort((a, b) => a.id.localeCompare(b.id));
      this.docsByCollectionPath.set(collectionPath, docs);
    }
  }

  getDocument(path: string): Promise<FirestoreDoc | null> {
    return Promise.resolve(this.docByPath.get(path) ?? null);
  }

  listCollectionDocs(path: string): Promise<FirestoreDoc[]> {
    return Promise.resolve([...(this.docsByCollectionPath.get(path) ?? [])]);
  }

  listCollectionDocsPage(
    path: string,
    options?: { pageSize?: number; pageToken?: string | null },
  ): Promise<{ docs: FirestoreDoc[]; nextPageToken: string | null }> {
    const pageSize = Math.max(1, Math.min(options?.pageSize ?? 100, 500));
    const docs = this.docsByCollectionPath.get(path) ?? [];
    const offset = options?.pageToken
      ? Number.parseInt(options.pageToken, 10)
      : 0;
    const safeOffset = Number.isFinite(offset) && offset > 0 ? offset : 0;
    const pageDocs = docs.slice(safeOffset, safeOffset + pageSize);
    const nextOffset = safeOffset + pageDocs.length;
    const nextPageToken = nextOffset < docs.length ? String(nextOffset) : null;
    return Promise.resolve({
      docs: [...pageDocs],
      nextPageToken,
    });
  }

  listCollectionDocsPageByTimeWindow(
    path: string,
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
    const docs = [...(this.docsByCollectionPath.get(path) ?? [])]
      .filter((doc) => {
        const tsMs = toEpochMs(doc.data[timestampField]);
        if (tsMs == null) {
          return false;
        }
        if (sinceMs != null && tsMs <= sinceMs) {
          return false;
        }
        if (cutoffMs != null && tsMs > cutoffMs) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aTs = toEpochMs(a.data[timestampField]) ?? 0;
        const bTs = toEpochMs(b.data[timestampField]) ?? 0;
        if (aTs !== bTs) {
          return aTs - bTs;
        }
        return a.path.localeCompare(b.path);
      });

    const offset = options.pageToken
      ? Number.parseInt(options.pageToken, 10)
      : 0;
    const safeOffset = Number.isFinite(offset) && offset > 0 ? offset : 0;
    const pageDocs = docs.slice(safeOffset, safeOffset + pageSize);
    const nextOffset = safeOffset + pageDocs.length;
    const nextPageToken = nextOffset < docs.length ? String(nextOffset) : null;

    return Promise.resolve({
      docs: [...pageDocs],
      nextPageToken,
    });
  }

  listCollectionIds(documentPath: string): Promise<string[]> {
    const prefix = `${documentPath}/`;
    const ids = new Set<string>();
    for (const collectionPath of this.docsByCollectionPath.keys()) {
      if (!collectionPath.startsWith(prefix)) continue;
      const remainder = collectionPath.slice(prefix.length);
      if (!remainder || remainder.includes("/")) continue;
      ids.add(remainder);
    }
    return Promise.resolve([...ids].sort());
  }
}

export function buildFirestoreDataFromOverride(
  userId: string,
  override: MigrationSourceOverride,
): FirestoreUserData {
  const createDoc = (
    collectionPath: string,
    source: SourceOverrideDoc,
  ): FirestoreDoc => ({
    id: source.id,
    path: `${collectionPath}/${source.id}`,
    data: source.data ?? {},
    createTime: source.createTime,
    updateTime: source.updateTime,
  });

  const userDoc =
    override.userDoc != null
      ? {
          id: override.userDoc.id ?? userId,
          path: `users/${userId}`,
          data: override.userDoc.data ?? {},
          createTime: override.userDoc.createTime,
          updateTime: override.userDoc.updateTime,
        }
      : null;

  const entitlementsDoc =
    override.entitlementsDoc != null
      ? {
          id: override.entitlementsDoc.id ?? "current",
          path: `users/${userId}/entitlements/current`,
          data: override.entitlementsDoc.data ?? {},
          createTime: override.entitlementsDoc.createTime,
          updateTime: override.entitlementsDoc.updateTime,
        }
      : null;

  const contentEntities = (override.contentEntities ?? []).map((doc) => ({
    ...createDoc(`users/${userId}/contentEntities`, doc),
    embeddings: (doc.embeddings ?? []).map((embeddingDoc) =>
      createDoc(
        `users/${userId}/contentEntities/${doc.id}/embeddings`,
        embeddingDoc,
      ),
    ),
  }));

  const sharedDataYoutubeTranscriptLanguageDocs = (
    override.sharedDataYoutubeTranscriptLanguageDocs ?? []
  ).map((doc) => {
    const rawLanguage =
      typeof doc.language === "string" ? doc.language : doc.id;
    const normalizedLanguage = rawLanguage.trim().toLowerCase() || "en";
    return {
      id: normalizedLanguage,
      path: `sharedData/transcripts/youtubeTranscriptsAndSummaries/${doc.youtubeId}/languages/${normalizedLanguage}`,
      data: doc.data ?? {},
      createTime: doc.createTime,
      updateTime: doc.updateTime,
    };
  });

  const contentSourceEntities = (override.contentSourceEntities ?? []).map(
    (doc) => createDoc(`users/${userId}/contentSourceEntities`, doc),
  );

  const tags = (override.tags ?? []).map((doc) =>
    createDoc(`users/${userId}/tags`, doc),
  );

  const tagFolders = (override.tagFolders ?? []).map((doc) => ({
    ...createDoc(`users/${userId}/tagFolders`, doc),
    folderMembers: (doc.folderMembers ?? []).map((memberDoc) =>
      createDoc(
        `users/${userId}/tagFolders/${doc.id}/folderMembers`,
        memberDoc,
      ),
    ),
  }));

  const aiChatThreads = (override.aiChatThreads ?? []).map((doc) => ({
    ...createDoc(`users/${userId}/aiChatThreads`, doc),
    messages: (doc.messages ?? []).map((msgDoc) =>
      createDoc(`users/${userId}/aiChatThreads/${doc.id}/messages`, msgDoc),
    ),
  }));

  const promptTemplates = (override.promptTemplates ?? []).map((doc) =>
    createDoc(`users/${userId}/promptTemplates`, doc),
  );

  return {
    userDoc,
    entitlementsDoc,
    contentEntities,
    sharedDataYoutubeTranscriptLanguageDocs,
    contentSourceEntities,
    tags,
    tagFolders,
    aiChatThreads,
    promptTemplates,
    unknownCollections: override.unknownCollections ?? [],
  };
}
