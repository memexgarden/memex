import { Effect } from "effect";
import { Logic } from "@app/common/features/core/logic/logic";
import type { UserXApiAccess } from "../../twitter/types";
import { attempt } from "../../core/utils/attempt";
import type { XSyncApiServiceInterface } from "../types";
import type { XSyncStorageInterface } from "../storage/types";
import { XWebhookKeysUnavailableError } from "../utils/x-webhook-keys-unavailable-error";

interface XSyncWebhookLogicDeps {
  services: { xSync: XSyncApiServiceInterface };
  storage: { xSync: XSyncStorageInterface };
  resolveXApiAccess(userId: string): Promise<UserXApiAccess>;
}

export class XSyncWebhookLogic extends Logic<
  XSyncWebhookLogicDeps,
  Record<string, never>
> {
  constructor(deps: XSyncWebhookLogicDeps) {
    super({ deps, initialState: {} });
  }

  /** Gives nothing for an unknown webhook, and fails when its keys do not work. */
  getConsumerSecret(
    webhookKey: string,
  ): Effect.Effect<string | undefined, unknown> {
    return Effect.gen({ self: this }, function* () {
      // Webhooks on a user's own app are checked with that app's secret.
      const connection =
        yield* this.deps.storage.xSync.getConnectionByWebhookKey(webhookKey);
      if (!connection) return undefined;
      const access = yield* attempt(() =>
        this.deps.resolveXApiAccess(connection.userId),
      ).pipe(
        Effect.mapError((error) => new XWebhookKeysUnavailableError(error)),
      );
      const secret =
        access.source === "own_keys"
          ? access.keys.oauth1?.apiKeySecret
          : undefined;
      return secret ?? (yield* Effect.fail(new XWebhookKeysUnavailableError()));
    });
  }

  getCrcResponseToken(crcToken: string, consumerSecret?: string): string {
    return this.deps.services.xSync.getWebhookCrcResponseToken(
      crcToken,
      consumerSecret,
    );
  }

  verifySignature(
    params: Parameters<XSyncApiServiceInterface["verifyWebhookSignature"]>[0],
  ): boolean {
    return this.deps.services.xSync.verifyWebhookSignature(params);
  }
}
