import { Effect } from "effect";
import type {
  RetryFailedSaveContentProcessingRequestInput,
  SaveContentInput,
  SaveContentItemInput,
} from "@app/common/features/page-interactions/handlers/types";
import { attempt } from "../../core/utils/attempt";
import { isSaveContentUrlInput } from "../../core/utils/is-save-content-url-input";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { getContentIdForUrl } from "./save-content-entity-shared";
import { getUserLibraryEntryForContentId } from "./get-user-library-entry-for-content-id";
import { isForcedRetryProcessingPayload } from "./is-forced-retry-processing-payload";
import { replaceContentId } from "./resolve-save-after-request";

type Address = NonNullable<SaveContentInput["sourcePage"]>;

interface PageEntity {
  id?: string | null;
  external_id?: string | null;
  url?: string | null;
  type?: string | null;
}

function isPage(entity: PageEntity | undefined, page: Address) {
  if (!entity || entity.type === "annotation" || entity.type === "selector")
    return false;
  return (
    entity.id === page.contentId ||
    entity.external_id === page.externalId ||
    !!(entity.url && getContentIdForUrl(entity.url) === page.externalId)
  );
}

function bringsPage(input: SaveContentInput, page: Address) {
  return (
    isPage(input.data, page) ||
    input.unsavedReferences?.some((ref) => isPage(ref.entity, page))
  );
}

export function resolveSourcePage(
  payload: SaveContentItemInput,
  {
    deps,
    processingRequestId,
    waitForRequestMs,
  }: {
    deps: FunctionHandlerDeps;
    processingRequestId: string;
    waitForRequestMs?: number;
  },
  retry: (
    input: RetryFailedSaveContentProcessingRequestInput,
    deps: FunctionHandlerDeps,
  ) => Effect.Effect<unknown, unknown>,
): Effect.Effect<SaveContentItemInput, unknown> {
  const { userId, storage } = deps;
  if (
    !userId ||
    isSaveContentUrlInput(payload) ||
    !payload.sourcePage ||
    payload.publicToken ||
    payload.sharedResourceId ||
    "grantedShareId" in payload ||
    !["annotation", "selector"].includes(payload.data.type ?? "")
  )
    return Effect.succeed(payload);
  const page = payload.sourcePage;
  const findInLibrary = (contentEntityId: string) =>
    attempt(() =>
      getUserLibraryEntryForContentId({ deps, userId, contentEntityId }),
    ).pipe(Effect.map((entry) => entry?.contentId));
  const lookup = Effect.gen(function* () {
    const id = yield* findInLibrary(page.contentId);
    if (id) return id;
    const entity = yield* attempt(() =>
      storage.pageInteractions.findContentInUserLibraryByExternalId(
        page.externalId,
        { user_id: userId },
      ),
    );
    if (entity) return entity.id;
    const alias = yield* storage.pageInteractions.findPostAlias(
      page.externalId,
    );
    return alias ? yield* findInLibrary(alias) : undefined;
  });
  const lookupWithSaves = Effect.gen(function* () {
    const id = yield* lookup;
    if (id) return id;
    const saves = yield* storage.contentProcessing.listSavedSources({
      userId,
      page,
    });
    const saved = saves.find((save) => isPage(save, page));
    return saved ? yield* findInLibrary(saved.content_entity_id) : undefined;
  });
  const waitFor = (requestId: string) =>
    attempt(() =>
      deps.pageInteractionsRuntimeWorkflow.contentProcessing.waitForContentProcessingStage(
        { deps, requestId, stage: "fetch", timeoutMs: waitForRequestMs },
      ),
    );
  const candidate = ({
    failed,
    brings = bringsPage,
  }: {
    failed: boolean;
    brings?: typeof bringsPage;
  }) =>
    Effect.gen(function* () {
      for (let offset = 0; ;) {
        const rows = yield* storage.contentProcessing.listSourceSaves({
          userId,
          page,
          failed,
          offset,
        });
        const match = rows.find(
          (row) =>
            row.id !== processingRequestId &&
            brings(row.original_payload as unknown as SaveContentInput, page),
        );
        if (match) return match.id;
        if (rows.length === 0) return;
        offset += rows.length;
      }
    });
  return Effect.gen(function* () {
    let id = yield* lookup;
    if (bringsPage(payload, page)) {
      if (!id) {
        // Waiting for a second note that also carries the page could make the
        // two notes wait for each other. A save of the page alone never waits.
        const running = yield* candidate({
          failed: false,
          brings: (input) => isPage(input.data, page),
        });
        if (!running) return payload;
        // If that save fails, this note still has the page.
        yield* Effect.ignore(waitFor(running));
        id = yield* lookupWithSaves;
        if (!id) return payload;
      }
      return replaceContentId(
        {
          ...payload,
          unsavedReferences: payload.unsavedReferences?.filter(
            (ref) =>
              ref.clientReferenceId !== page.contentId ||
              ref.entity?.type === "selector",
          ),
        },
        page.contentId,
        id,
      );
    }
    if (!id) {
      const running = yield* candidate({ failed: false });
      if (running) {
        yield* waitFor(running);
      } else if (isForcedRetryProcessingPayload(payload)) {
        const failed = yield* candidate({ failed: true });
        if (failed && !(yield* lookupWithSaves))
          yield* retry(
            {
              action: "retryFailedSaveContentProcessingRequest",
              processingRequestId: failed,
            },
            deps,
          );
      }
      // The save may have finished after the first library read.
      id = yield* lookupWithSaves;
    }
    return id ? replaceContentId(payload, page.contentId, id) : payload;
  });
}
