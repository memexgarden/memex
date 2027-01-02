import { Effect } from "effect";
import { readPostgrestEffect } from "../../core/storage/backend-read-query";
import { writePostgrestEffect } from "../../core/utils/postgrest-write";
import type { BackendDatabaseClient } from "../../core/database/database";
import type { CommonJson } from "@app/common/features/core/database/database-client-types";
import type { ObjectStorageServiceInterface } from "@app/common/features/object-storage/types";
import type { BookContentEntityRow, BookIdentityAliasInput } from "./types";

function toCommonJson(value: unknown): NonNullable<CommonJson> {
  return value as NonNullable<CommonJson>;
}

export class BookStorage {
  constructor(
    private readonly deps: {
      db: BackendDatabaseClient;
      objectStorage: ObjectStorageServiceInterface;
    },
  ) {}

  findBookContentIdByAliasKeys(
    aliasKeys: readonly string[],
  ): Effect.Effect<string | null, unknown> {
    const normalizedAliasKeys = [
      ...new Set(
        aliasKeys
          .map((aliasKey) => aliasKey.trim())
          .filter((aliasKey) => aliasKey.length > 0),
      ),
    ];
    if (normalizedAliasKeys.length === 0) return Effect.succeed(null);

    return readPostgrestEffect((signal) =>
      this.deps.db
        .from("content_identity_aliases")
        .select("content_id, created_at, content_entities!inner(type,user_id)")
        .in("alias_key", normalizedAliasKeys)
        .eq("content_entities.type", "book")
        .is("content_entities.user_id", null)
        .order("created_at", { ascending: true })
        .limit(1)
        .abortSignal(signal),
    ).pipe(Effect.map((data) => data[0]?.content_id ?? null));
  }

  async getBookContentEntity(
    contentEntityId: string,
  ): Promise<BookContentEntityRow | null> {
    const { data, error } = await this.deps.db
      .from("content_entities")
      .select("id, type, external_id, metadata")
      .eq("id", contentEntityId)
      .maybeSingle();

    if (error) {
      throw error;
    }

    return (data as BookContentEntityRow | null) ?? null;
  }

  async findBookByExternalId(params: {
    externalId: string;
    excludeContentEntityId: string;
  }): Promise<BookContentEntityRow | null> {
    const { data, error } = await this.deps.db
      .from("content_entities")
      .select("id, type, external_id, metadata")
      .eq("type", "book")
      .eq("external_id", params.externalId)
      .neq("id", params.excludeContentEntityId)
      .order("created_at", { ascending: true })
      .limit(1);

    if (error) {
      throw error;
    }

    return (data?.[0] as BookContentEntityRow | undefined) ?? null;
  }

  async uploadBookCover(params: {
    storagePath: string;
    bytes: Uint8Array;
    contentType: string;
  }): Promise<void> {
    const { error } = await this.deps.objectStorage.upload({
      bucket: "images",
      path: params.storagePath,
      body: params.bytes,
      contentType: params.contentType,
      upsert: true,
    });

    if (error) {
      throw error;
    }
  }

  async updateBookExternalId(params: {
    contentEntityId: string;
    externalId: string;
  }): Promise<void> {
    const { error } = await this.deps.db
      .from("content_entities")
      .update({ external_id: params.externalId })
      .eq("id", params.contentEntityId);

    if (error) {
      throw error;
    }
  }

  /** The source must name the target as its successor first. */
  moveBookIdentityAliases(params: {
    fromContentId: string;
    toContentId: string;
  }): Effect.Effect<void, unknown> {
    return writePostgrestEffect(() =>
      this.deps.db
        .from("content_identity_aliases")
        .update({ content_id: params.toContentId })
        .eq("content_id", params.fromContentId),
    ).pipe(Effect.asVoid);
  }

  upsertBookIdentityAliases(
    aliases: readonly BookIdentityAliasInput[],
  ): Effect.Effect<void, unknown> {
    const rows = aliases
      .map((alias) => ({
        alias_key: alias.aliasKey.trim(),
        content_id: alias.bookContentId,
        alias_source: alias.aliasSource,
        confidence: alias.confidence ?? "high",
        metadata: toCommonJson(alias.metadata ?? {}),
      }))
      .filter((alias) => alias.alias_key.length > 0);
    if (!rows.length) return Effect.void;

    return Effect.gen({ self: this }, function* () {
      const stored = yield* readPostgrestEffect((signal) =>
        this.deps.db
          .from("content_identity_aliases")
          .select("alias_key,content_id")
          .in(
            "alias_key",
            rows.map((row) => row.alias_key),
          )
          .abortSignal(signal),
      );
      const owners = new Map(
        stored.map((row) => [row.alias_key, row.content_id]),
      );
      // A key of another book stays there, and must not stop the others.
      const writable = rows.filter(
        (row) =>
          (owners.get(row.alias_key) ?? row.content_id) === row.content_id,
      );
      if (!writable.length) return;
      yield* writePostgrestEffect(() =>
        this.deps.db
          .from("content_identity_aliases")
          .upsert(writable, { onConflict: "alias_key" }),
      );
    });
  }
}
