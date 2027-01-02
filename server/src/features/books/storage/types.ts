import type { Effect } from "effect";

export interface BookStorageInterface {
  findBookContentIdByAliasKeys(
    aliasKeys: readonly string[],
  ): Effect.Effect<string | null, unknown>;
  getBookContentEntity(
    contentEntityId: string,
  ): Promise<BookContentEntityRow | null>;
  findBookByExternalId(params: {
    externalId: string;
    excludeContentEntityId: string;
  }): Promise<BookContentEntityRow | null>;
  uploadBookCover(params: {
    storagePath: string;
    bytes: Uint8Array;
    contentType: string;
  }): Promise<void>;
  updateBookExternalId(params: {
    contentEntityId: string;
    externalId: string;
  }): Promise<void>;
  moveBookIdentityAliases(params: {
    fromContentId: string;
    toContentId: string;
  }): Effect.Effect<void, unknown>;
  upsertBookIdentityAliases(
    aliases: readonly BookIdentityAliasInput[],
  ): Effect.Effect<void, unknown>;
}

export type BookContentEntityRow = {
  id: string;
  type: string;
  external_id: string | null;
  metadata: unknown;
};

export type BookIdentityAliasInput = {
  aliasKey: string;
  bookContentId: string;
  aliasSource: BookIdentityAliasSource;
  confidence?: BookIdentityAliasConfidence;
  metadata?: Record<string, unknown>;
};

type BookIdentityAliasSource = "isbn" | "google_books" | "kindle";

type BookIdentityAliasConfidence = "high" | "medium" | "low";
