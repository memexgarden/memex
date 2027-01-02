import { Effect } from "effect";
import type { DeleteUserAccountOutput } from "../handlers/types";
import type { UsageEntitlement } from "@app/common/features/entitlements/storage/types";
import { Logic } from "@app/common/features/core/logic/logic";
import type {
  BackendStorageModules,
  BackendServicesModules,
} from "~/features/core/types";
import type { UserDeletionSearchIndex } from "../types";

function getStoredStripeSubscriptionId(
  entitlements: UsageEntitlement | null | undefined,
): string | null {
  const billingId = entitlements?.lemonsqueezyId?.trim();
  // This legacy field can also contain one-time checkout IDs.
  if (!billingId?.startsWith("sub_")) {
    return null;
  }

  return billingId;
}

type DeleteUserAccountDeps = {
  storage: Pick<BackendStorageModules, "searchQdrant"> & {
    user: Pick<
      BackendStorageModules["user"],
      "deleteUserData" | "getUserEffect"
    >;
  };
  services: Pick<
    BackendServicesModules,
    "stripe" | "authAdmin" | "backendSentry" | "logger" | "productAnalytics"
  >;
  searchIndex: UserDeletionSearchIndex;
};

export class DeleteUserAccountLogic extends Logic<
  DeleteUserAccountDeps,
  Record<string, never>
> {
  constructor(deps: DeleteUserAccountDeps) {
    super({ deps, initialState: {} });
  }

  execute(
    userId: string | null,
  ): Effect.Effect<DeleteUserAccountOutput, unknown> {
    const { services } = this.deps;
    if (!userId) {
      return Effect.fail(new Error("User ID not found"));
    }

    // A deletion that stops between its steps would leave a part of the account.
    return this.deleteAccount(userId).pipe(
      Effect.catch((error) => {
        services.logger.error("Failed to delete user account", { error });
        services.backendSentry.captureException(error, {
          context: "delete-user-account",
          extras: { userId },
        });
        return Effect.fail(new Error("Failed to delete user account"));
      }),
      Effect.uninterruptible,
    );
  }

  private deleteAccount(
    userId: string,
  ): Effect.Effect<DeleteUserAccountOutput, unknown> {
    return Effect.gen({ self: this }, function* () {
      const { storage, services, searchIndex } = this.deps;
      const user = yield* storage.user.getUserEffect(userId);
      // Before anything else changes, so that a person can try again when it fails.
      yield* services.productAnalytics.deletePerson({
        userId,
        deletionKey:
          user?.settings?.productAnalytics.config.deletionKey ?? null,
      });
      if (services.stripe.isConfigured?.() !== false) {
        const subscriptionId = getStoredStripeSubscriptionId(
          user?.entitlements,
        );
        yield* services.stripe.cancelUserSubscriptions({
          userId,
          subscriptionId:
            user?.entitlements?.status === "cancelled" ? null : subscriptionId,
        });
      }

      const searchIndexTargets = storage.searchQdrant
        ? yield* searchIndex.collectTargets(userId)
        : null;

      yield* Effect.tryPromise({
        try: () => storage.user.deleteUserData(userId),
        catch: (error) => error,
      });
      yield* Effect.tryPromise({
        try: () => services.authAdmin.deleteUser(userId),
        catch: (error) => error,
      });
      if (searchIndexTargets) {
        // The account is gone, so a retry cannot help the person. Database
        // triggers queued the same update, and the search sync worker repeats it.
        yield* searchIndex.syncAfterDeletion(searchIndexTargets).pipe(
          Effect.catch((error) =>
            Effect.sync(() =>
              services.backendSentry.captureException(error, {
                context: "delete-user-account:search-index",
                extras: { userId },
              }),
            ),
          ),
        );
      }
      return { success: true };
    });
  }
}
