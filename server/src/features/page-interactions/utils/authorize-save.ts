import { Effect } from "effect";
import type { SaveContentItemInput } from "@app/common/features/page-interactions/handlers/types";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import type { SaveContentInputInternal } from "../logic/types";
import { assertSaveTargetsAreAccessible } from "./assert-save-targets-are-accessible";

type SavePayload = SaveContentItemInput | SaveContentInputInternal;

/** Stores the access that the link of the save gives, and returns its share. */
function claimShareOfSave(
  payload: SavePayload,
  deps: FunctionHandlerDeps,
): Effect.Effect<string | undefined, unknown> {
  return deps.pageInteractionsRuntimeWorkflow.sharing
    .ensurePublicSharedGrantForSaveRequest({
      payload,
      userId: deps.userId,
      ensureGrantForToken: (publicToken) =>
        deps.sharingAccessWorkflow.ensurePublicSharedGrantForToken({
          deps,
          publicToken,
        }),
    })
    .pipe(
      Effect.uninterruptible,
      Effect.map((grant) => grant?.shared_resource_id),
    );
}

/** A stored request names the share. Its link would open it for anyone. */
export function withoutShareLink<Payload extends SavePayload>(
  payload: Payload,
  grantedShareId?: string,
): Payload {
  if (payload.publicToken === undefined) return payload;
  const { publicToken: _publicToken, ...rest } = payload;
  return {
    ...rest,
    ...(grantedShareId ? { grantedShareId } : {}),
  } as Payload;
}

/**
 * Lets the user of a share link write, and refuses a target of others.
 * Returns the payload to store, which has no link.
 */
export function authorizeSave<Payload extends SavePayload>(
  payload: Payload,
  deps: FunctionHandlerDeps,
): Effect.Effect<Payload, unknown> {
  return Effect.gen(function* () {
    const grantedShareId = yield* claimShareOfSave(payload, deps);
    yield* assertSaveTargetsAreAccessible({ payload, deps });
    return withoutShareLink(payload, grantedShareId);
  });
}

/** The items of an import to store. Their targets are checked when they run. */
export function claimSharesOfItems(
  items: SaveContentItemInput[],
  deps: FunctionHandlerDeps,
): Effect.Effect<SaveContentItemInput[], unknown> {
  return Effect.gen(function* () {
    const shareIds = new Map<string, string | undefined>();
    for (const item of items) {
      const { publicToken } = item;
      // A save that names its share does not use its link.
      if (!publicToken || item.sharedResourceId?.trim()) continue;
      if (shareIds.has(publicToken)) continue;
      shareIds.set(publicToken, yield* claimShareOfSave(item, deps));
    }
    return items.map((item) =>
      withoutShareLink(item, shareIds.get(item.publicToken ?? "")),
    );
  });
}
