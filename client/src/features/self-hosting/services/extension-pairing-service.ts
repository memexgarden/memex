import { Effect } from "effect";
import { createServerError } from "../utils/server-error";
import type { ExtensionPairingServiceInterface } from "../types";
import { attempt } from "../utils/attempt";
import { readJson, requestInstance } from "../utils/request-instance";

/** Every tab has this service, so its schema loads only for a sign-in. */
const loadResponseSchema = attempt(async () => {
  const { memexCreatePairingCodeResponseSchema } =
    await import("@app/common/features/self-hosting/utils/pairing");
  return memexCreatePairingCodeResponseSchema;
});

export class ExtensionPairingService implements ExtensionPairingServiceInterface {
  constructor(private readonly deps: { fetch: typeof globalThis.fetch }) {}

  createCode({
    publicOrigin,
    extensionId,
    instanceId,
    nonce,
    session,
  }: Parameters<ExtensionPairingServiceInterface["createCode"]>[0]) {
    const { fetch } = this.deps;
    return loadResponseSchema.pipe(
      Effect.flatMap((responseSchema) =>
        requestInstance({
          fetch,
          url: `${publicOrigin}/api/auth/extension-pairing/code`,
          init: {
            method: "POST",
            headers: {
              Authorization: `Bearer ${session.accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              extensionId,
              instanceId,
              nonce,
              session: {
                accessToken: session.accessToken,
                refreshToken: session.refreshToken,
                expiresAt: session.expiresAt,
              },
            }),
          },
          read: (response) =>
            Effect.gen(function* () {
              if (!response.ok) {
                return yield* Effect.fail(
                  createServerError(
                    "The Memex server could not connect the extension. Try again.",
                    { code: "PAIRING_CODE_REFUSED", status: response.status },
                  ),
                );
              }
              const body = yield* readJson(response);
              return yield* Effect.try({
                try: () => responseSchema.parse(body),
                catch: (error) => error,
              });
            }),
        }),
      ),
    );
  }
}
