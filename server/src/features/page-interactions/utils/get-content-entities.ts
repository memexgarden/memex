import { Effect } from "effect";
import { isUuidString } from "@app/common/features/core/utils/content/content-id-policy";
import type {
  GetContentEntitiesInput,
  GetContentEntitiesOutput,
} from "@app/common/features/page-interactions/handlers/types";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { FunctionHandlerDeps } from "~/features/core/handlers/types";
import { hydrateContentEntityBodiesEffect } from "../../core/utils/hydrate-content-entity-bodies";
import { isPublicSharedResourceAccessMode } from "../../core/utils/sharing-access";
import { normalizeWebContentEntitiesForResponse } from "./normalize-web-content-entity";

/**
 * Public social post types whose video transcript can be loaded from the
 * reader sidebar after saving with `skipUserLibrary: true`.
 */
const UNSAVED_SOCIAL_VIDEO_TRANSCRIPT_TYPES = new Set([
  "twitter",
  "tiktok",
  "instagram",
  "facebook",
  "linkedin",
  "reddit",
]);

export type GetContentEntitiesDeps = {
  storage: Pick<
    FunctionHandlerDeps["storage"],
    "contentBodies" | "pageInteractions" | "sharing"
  >;
  services: Pick<FunctionHandlerDeps["services"], "crypto">;
  sharingAccessWorkflow: Pick<
    FunctionHandlerDeps["sharingAccessWorkflow"],
    | "isContentIdWithinSharedLibraryEntryReadScope"
    | "resolvePublicSharedAccessContextEffect"
  >;
};

type GetContentEntitiesContext = GetContentEntitiesDeps &
  Pick<FunctionHandlerDeps, "userId"> & {
    filterShownInSharedKeywordViews?: (
      userId: string,
      contentEntityIds: string[],
    ) => Effect.Effect<string[], unknown>;
  };

function read<A>(request: () => Promise<A>): Effect.Effect<A, unknown> {
  return Effect.tryPromise({ try: request, catch: (error) => error });
}

// Stored page HTML and media transcripts load only when the caller asks.
function loadRequestedBodiesEffect(
  entities: ContentEntity[],
  input: GetContentEntitiesInput,
  deps: GetContentEntitiesContext,
): Effect.Effect<ContentEntity[], unknown> {
  return hydrateContentEntityBodiesEffect({
    contentBodies: deps.storage.contentBodies,
    entities,
    bodies: {
      html: input.includeHtml === true,
      transcripts: input.includeTranscript === true,
    },
    keepHtml: true,
  });
}

export function getContentEntitiesEffect(
  input: GetContentEntitiesInput,
  deps: GetContentEntitiesContext,
): Effect.Effect<GetContentEntitiesOutput, unknown> {
  return Effect.gen(function* () {
    const publicToken = input.publicToken?.trim();
    const publicNoteId = input.publicNoteId?.trim();
    const sharedResourceId = input.sharedResourceId?.trim();
    if (publicNoteId) {
      const publicNote =
        yield* deps.storage.sharing.getPublicAnnotationById(publicNoteId);
      if (!publicNote) {
        return [];
      }

      const requestedContentIds = [...new Set(input.contentIds)];
      const requestedContentId = requestedContentIds[0];
      if (requestedContentIds.length !== 1 || !requestedContentId) {
        return yield* Effect.fail(
          new Error("Requested content is outside the public note scope"),
        );
      }

      if (requestedContentId !== publicNote.id) {
        const references = yield* read(() =>
          deps.storage.pageInteractions.getReferencedContentForUserLibraryEntry(
            publicNote.owner_user_id,
            publicNote.id,
          ),
        );
        const referencedEntity = references.contentEntities.find(
          (entity) => entity.id === requestedContentId,
        );
        if (
          !referencedEntity ||
          (referencedEntity.type === "annotation" &&
            referencedEntity.private === true)
        ) {
          return yield* Effect.fail(
            new Error("Requested content is outside the public note scope"),
          );
        }

        return yield* read(() =>
          normalizeWebContentEntitiesForResponse([referencedEntity], {
            includeHtml: false,
          }),
        );
      }

      const directEntities = yield* read(() =>
        deps.storage.pageInteractions.getDirectContentEntitiesByIds(
          [requestedContentId],
          {
            user_id: publicNote.owner_user_id,
            includeHtml: input.includeHtml,
          },
        ),
      );
      const entities = yield* loadRequestedBodiesEffect(
        directEntities,
        input,
        deps,
      );

      return yield* read(() =>
        normalizeWebContentEntitiesForResponse(entities, {
          includeHtml: input.includeHtml === true,
        }),
      );
    }

    if (!publicToken) {
      if (sharedResourceId) {
        const sharedResource =
          yield* deps.storage.sharing.getSharedResourceById(sharedResourceId);
        if (
          !sharedResource ||
          sharedResource.resource_type !== "library_entry" ||
          typeof sharedResource.resource_id !== "string"
        ) {
          return yield* Effect.fail(
            new Error("Shared library entry not found"),
          );
        }

        const isOwner = sharedResource.owner_user_id === deps.userId;
        const userId = deps.userId;
        const activeGrant =
          !userId || isOwner
            ? null
            : yield* deps.storage.sharing.getActiveGrant({
                sharedResourceId,
                granteeUserId: userId,
              });
        if (
          !isOwner &&
          !activeGrant &&
          !isPublicSharedResourceAccessMode(sharedResource.access_mode)
        ) {
          return yield* Effect.fail(
            new Error("Shared library entry not found"),
          );
        }

        const requestedContentIds = [...new Set(input.contentIds)];
        const requestedContentId = requestedContentIds[0];
        if (requestedContentIds.length !== 1 || !requestedContentId) {
          return yield* Effect.fail(
            new Error("Requested content is outside the shared scope"),
          );
        }

        const resourceId = sharedResource.resource_id;
        if (requestedContentId === resourceId) {
          const sharedEntities = yield* read(() =>
            deps.storage.pageInteractions.getContentEntitiesByIds(
              [resourceId],
              {
                user_id: sharedResource.owner_user_id,
                includeHtml: input.includeHtml,
              },
            ),
          );
          const entities = yield* loadRequestedBodiesEffect(
            sharedEntities,
            input,
            deps,
          );

          return yield* read(() =>
            normalizeWebContentEntitiesForResponse(entities, {
              includeHtml: input.includeHtml === true,
            }),
          );
        }

        const contentEntity =
          yield* deps.storage.sharing.getShareableContentEntityById({
            ownerUserId: sharedResource.owner_user_id,
            contentEntityId: resourceId,
          });
        const inScope = contentEntity
          ? yield* deps.sharingAccessWorkflow.isContentIdWithinSharedLibraryEntryReadScope(
              {
                deps,
                rootContentEntityId: contentEntity.id,
                rootContentType: contentEntity.content_type,
                requestedContentId,
              },
            )
          : false;
        if (!inScope) {
          return yield* Effect.fail(
            new Error("Requested content is outside the shared scope"),
          );
        }

        const directEntities = yield* read(() =>
          deps.storage.pageInteractions.getDirectContentEntitiesByIds(
            [requestedContentId],
            {
              user_id: sharedResource.owner_user_id,
              includeHtml: input.includeHtml,
            },
          ),
        );
        const entities = yield* loadRequestedBodiesEffect(
          directEntities,
          input,
          deps,
        );

        return yield* read(() =>
          normalizeWebContentEntitiesForResponse(entities, {
            includeHtml: input.includeHtml === true,
          }),
        );
      }

      if (!deps.userId) {
        return [];
      }

      const userId = deps.userId;
      const libraryEntities = yield* read(() =>
        deps.storage.pageInteractions.getContentEntitiesByIds(
          input.contentIds,
          {
            user_id: userId,
            includeHtml: input.includeHtml,
          },
        ),
      );
      // Transcript reads outside the library authorize each ID through the
      // database access rule and shared keyword views before reading. Unowned
      // public social video posts stay open for the unsaved sidebar flow.
      const libraryEntityIds = new Set(
        libraryEntities.map((entity) => entity.id),
      );
      const outsideLibraryIds =
        input.includeTranscript === true
          ? [
              ...new Set(
                input.contentIds.filter(
                  (id) => !libraryEntityIds.has(id) && isUuidString(id),
                ),
              ),
            ]
          : [];
      let allowedOutsideIds: string[] = [];
      if (outsideLibraryIds.length > 0) {
        const accessibleIds = new Set(
          yield* deps.storage.pageInteractions.listAccessibleContentIds({
            userId,
            contentIds: outsideLibraryIds,
          }),
        );
        const unresolvedIds = outsideLibraryIds.filter(
          (id) => !accessibleIds.has(id),
        );
        if (unresolvedIds.length > 0 && deps.filterShownInSharedKeywordViews) {
          const shownIds = yield* deps.filterShownInSharedKeywordViews(
            userId,
            unresolvedIds,
          );
          for (const id of shownIds) {
            accessibleIds.add(id);
          }
        }
        const remainingIds = outsideLibraryIds.filter(
          (id) => !accessibleIds.has(id),
        );
        if (remainingIds.length > 0 && input.includeHtml !== true) {
          const rows =
            yield* deps.storage.pageInteractions.listContentEntityLookupRows(
              remainingIds,
            );
          for (const row of rows) {
            if (
              row.user_id === null &&
              UNSAVED_SOCIAL_VIDEO_TRANSCRIPT_TYPES.has(row.type)
            ) {
              accessibleIds.add(row.id);
            }
          }
        }
        allowedOutsideIds = outsideLibraryIds.filter((id) =>
          accessibleIds.has(id),
        );
      }
      const outsideLibraryEntities =
        allowedOutsideIds.length > 0
          ? yield* read(() =>
              deps.storage.pageInteractions.getDirectContentEntitiesByIds(
                allowedOutsideIds,
                {
                  user_id: userId,
                  includeHtml: input.includeHtml,
                },
              ),
            )
          : [];
      const entityById = new Map(
        [...libraryEntities, ...outsideLibraryEntities].map((entity) => [
          entity.id,
          entity,
        ]),
      );
      return yield* loadRequestedBodiesEffect(
        outsideLibraryEntities.length > 0
          ? input.contentIds.flatMap((id) => {
              const entity = entityById.get(id);
              return entity ? [entity] : [];
            })
          : libraryEntities,
        input,
        deps,
      );
    }

    const sharedAccess =
      yield* deps.sharingAccessWorkflow.resolvePublicSharedAccessContextEffect({
        deps,
        publicToken,
      });
    if (sharedAccess.resourceType !== "library_entry") {
      return yield* Effect.fail(
        new Error("Public token is not valid for content entity access"),
      );
    }
    if (
      sharedResourceId &&
      sharedResourceId !== sharedAccess.sharedResourceId
    ) {
      return yield* Effect.fail(
        new Error("Requested content is outside the shared scope"),
      );
    }

    const requestedContentIds = [...new Set(input.contentIds)];
    const requestedContentId = requestedContentIds[0];
    if (requestedContentIds.length !== 1 || !requestedContentId) {
      return yield* Effect.fail(
        new Error("Requested content is outside the shared scope"),
      );
    }

    if (requestedContentId === sharedAccess.rootContentEntityId) {
      const sharedEntities = yield* read(() =>
        deps.storage.pageInteractions.getContentEntitiesByIds(
          [sharedAccess.rootContentEntityId],
          {
            user_id: sharedAccess.ownerUserId,
            includeHtml: input.includeHtml,
          },
        ),
      );
      const entities = yield* loadRequestedBodiesEffect(
        sharedEntities,
        input,
        deps,
      );

      return yield* read(() =>
        normalizeWebContentEntitiesForResponse(entities, {
          includeHtml: input.includeHtml === true,
        }),
      );
    }

    const inScope =
      yield* deps.sharingAccessWorkflow.isContentIdWithinSharedLibraryEntryReadScope(
        {
          deps,
          rootContentEntityId: sharedAccess.rootContentEntityId,
          rootContentType: sharedAccess.contentType,
          requestedContentId,
        },
      );
    if (!inScope) {
      return yield* Effect.fail(
        new Error("Requested content is outside the shared scope"),
      );
    }

    const directEntities = yield* read(() =>
      deps.storage.pageInteractions.getDirectContentEntitiesByIds(
        [requestedContentId],
        {
          user_id: sharedAccess.ownerUserId,
          includeHtml: input.includeHtml,
        },
      ),
    );
    const entities = yield* loadRequestedBodiesEffect(
      directEntities,
      input,
      deps,
    );

    return yield* read(() =>
      normalizeWebContentEntitiesForResponse(entities, {
        includeHtml: input.includeHtml === true,
      }),
    );
  });
}
