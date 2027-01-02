import { acknowledgeSave } from "../../core/utils/stored-save-error";
import { Clock, Effect, Result } from "effect";
import {
  ContentProcessingPendingError,
  type ClaimedSaveRequest,
  type SaveRequestTurn,
} from "../../content-processing/types";
import { DATABASE_RETRY } from "../../core/utils/attempt";
import type {
  ContentEntity,
  FunctionHandlerDeps,
  PageEntity,
} from "./save-content-entity-shared";
import { isSharedContentType } from "./save-content-entity-shared";

const CLAIM_POLL_INTERVAL = "250 millis";
/** As long as a caller waits for a stage of a save. */
const CLAIM_WAIT_MS = 6 * 60_000;
const CLAIM_RETRY_AFTER_MS = 5_000;

const POLL_INTERVAL = "100 millis";
/** The turn covers only database writes, so 15 seconds is far above normal. */
const MAX_POLLS = 150;

class SaveUnavailableError extends Error {
  readonly httpStatus = 503;

  constructor(options?: ErrorOptions) {
    super("Saving is temporarily unavailable. Please try again.", options);
    this.name = "SaveUnavailableError";
  }
}

/**
 * Copies of these find one row without a turn: an image and a selector have an
 * ID of their own, and the PDF import finds its row before the store step.
 */
const TYPES_WITHOUT_TURN = new Set<string | undefined>([
  "image",
  "pdf",
  "selector",
]);

/** Names the stored row that all copies of this save must share. */
function getSaveTurnKey(
  entityData: Partial<ContentEntity>,
  userId: string | null | undefined,
): string | null {
  const { type, external_id: externalId } = entityData;
  if (!type || !externalId || TYPES_WITHOUT_TURN.has(type)) return null;
  const isSharedRow =
    isSharedContentType(type) ||
    (entityData as Partial<PageEntity>).public_web_scope ===
      "shared-public-web";
  const owner = isSharedRow ? "shared" : (userId ?? "anonymous");
  return `save-content:${owner}:${type}:${externalId}`;
}

type SaveTurnServices = Pick<
  FunctionHandlerDeps["services"],
  "backendSentry" | "workOwnership"
>;

function refuse(services: SaveTurnServices, options?: ErrorOptions) {
  return Effect.suspend(() => {
    const error = new SaveUnavailableError(options);
    services.backendSentry.captureException(error, {
      context: "save-content:turn",
    });
    return Effect.fail(error);
  });
}

/** Only the lock is tried again, so the work must not fail. */
function tryTurn<A>(
  services: SaveTurnServices,
  key: string,
  work: Effect.Effect<A>,
) {
  return services.workOwnership.runIfFree(key, work).pipe(
    Effect.retry(DATABASE_RETRY),
    Effect.catch((cause) => refuse(services, { cause })),
  );
}

/**
 * Waits until no other save fetches the same item for this user, so that each
 * try of a save updates one request. A link of an import shares the request of
 * that save, and waits only when the save can take its tags no more. A later try
 * stores its payload on the active request before it waits.
 */
export function claimSaveRequest(
  services: SaveTurnServices,
  request: SaveRequestTurn,
): Effect.Effect<ClaimedSaveRequest, unknown> {
  const claim = Effect.result(Effect.uninterruptible(request.claim));
  return Effect.gen(function* () {
    const waitUntil = (yield* Clock.currentTimeMillis) + CLAIM_WAIT_MS;
    let fetchingId: string | undefined;
    do {
      const turn = yield* tryTurn(services, request.key, claim).pipe(
        Effect.tapError((error) =>
          Effect.gen(function* () {
            if (fetchingId || !request.storeRefusal) return;
            const stored = yield* Effect.result(
              request.storeRefusal(error.message),
            );
            // The client tries again after this error, but not after one of the store.
            if (Result.isSuccess(stored)) {
              acknowledgeSave(error, stored.success.id);
            } else {
              services.backendSentry.captureException(stored.failure, {
                context: "save-content:refusal",
              });
            }
          }),
        ),
      );
      if (turn.acquired) {
        const claimed = yield* Effect.fromResult(turn.result);
        if ("id" in claimed) return claimed;
        fetchingId = claimed.fetchingId;
      }
      yield* Effect.interruptible(Effect.sleep(CLAIM_POLL_INTERVAL));
    } while ((yield* Clock.currentTimeMillis) < waitUntil);
    return yield* fetchingId
      ? Effect.fail(
          new ContentProcessingPendingError(
            "Another save of this item is still running",
            fetchingId,
            "fetch",
            CLAIM_RETRY_AFTER_MS,
          ),
        )
      : refuse(services);
  });
}

/**
 * Lets copies of one save store their content one after the other, so that the
 * later copies find the row and the library entry of the first. The work must
 * not save other content: two saves could then wait for each other.
 */
export function runInSaveTurn<A>(params: {
  entityData: Partial<ContentEntity>;
  userId: string | null | undefined;
  services: SaveTurnServices;
  work: Effect.Effect<A, unknown>;
}): Effect.Effect<A, unknown> {
  const { services, work } = params;
  const key = getSaveTurnKey(params.entityData, params.userId);
  if (!key) return work;
  return runInExclusiveSaveTurn({ key, services, work });
}

/**
 * Serializes concurrent writes to one annotation so an atomic precondition
 * update and its relationship/tag RPC cannot interleave across requests.
 */
export function runInAnnotationSaveTurn<A>(params: {
  userId: string;
  annotationId: string;
  services: SaveTurnServices;
  work: Effect.Effect<A, unknown>;
}): Effect.Effect<A, unknown> {
  return runInExclusiveSaveTurn({
    key: `save-annotation:${params.userId}:${params.annotationId}`,
    services: params.services,
    work: params.work,
  });
}

function runInExclusiveSaveTurn<A>(params: {
  key: string;
  services: SaveTurnServices;
  work: Effect.Effect<A, unknown>;
}): Effect.Effect<A, unknown> {
  const { key, services, work } = params;
  return Effect.gen(function* () {
    for (let poll = 0; poll < MAX_POLLS; poll += 1) {
      const turn = yield* tryTurn(services, key, Effect.result(work));
      if (turn.acquired) return yield* Effect.fromResult(turn.result);
      yield* Effect.sleep(POLL_INTERVAL);
    }
    return yield* refuse(services);
  });
}
