import { keepEmbeddedChunkRoles } from "../shared/embedded-chunk-roles";
import { indexCanonicalContent } from "../shared/handler-utils";
import type { IndexingHandler } from "../shared/types";

export const indexBookContent: IndexingHandler = (context) =>
  indexCanonicalContent(context, {
    selectEmbeddings: (embeddings) =>
      keepEmbeddedChunkRoles("book", embeddings),
    asyncEmbeddingsFunctionName: "process-content-embeddings",
    embeddingErrorLabel: "Book embedding error:",
  });
