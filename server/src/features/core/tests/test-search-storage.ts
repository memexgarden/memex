import { QdrantSearchStorage } from "../../search/storage/qdrant-search-storage";
import { SearchStorage } from "../../search/storage/search-storage";
import { createDirectSearchQueries } from "../../search/utils/pg-direct";
import { SearchL1Cache } from "../../search/utils/search-l1-cache";
import type { BackendDatabaseClient } from "../database/database";
import type { TestStack } from "./index";

/** The real search index of the test stack. `send` sees each request to it. */
export const createTestQdrantStorage = (
  stack: Pick<TestStack, "qdrantUrl" | "qdrantApiKey" | "qdrantCollection">,
  send?: typeof fetch,
) =>
  new QdrantSearchStorage({
    endpoint: stack.qdrantUrl,
    apiKey: stack.qdrantApiKey,
    collection: stack.qdrantCollection,
    fetch: send,
  });

/**
 * Real search storage. It reads through `db`, unless the test sets
 * `MEMEX_DIRECT_DATABASE_URL`. A test of the direct reads gives
 * `SearchStorage` its own pool, so that it also sees their errors.
 */
export const createTestSearchStorage = (db: BackendDatabaseClient) =>
  new SearchStorage({
    db,
    directQueries: createDirectSearchQueries(() => undefined),
  });

/** A memory cache that no other search filled. */
export const createTestSearchCache = () =>
  new SearchL1Cache({
    ttl: 60_000,
    embeddingMaxEntries: 64,
    rewriteMaxEntries: 64,
  });
