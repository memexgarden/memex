import { Effect } from "effect";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { attempt } from "~/features/core/utils/attempt.ts";
import { MEMEX_V1_FIREBASE_PROJECT_ID } from "~/features/memex-v1-migration/types.ts";

export interface FirebaseTokenServiceInterface {
  /** The Firebase account ID of a valid V1 sign-in token. */
  verifyIdToken(idToken: string): Effect.Effect<string, unknown>;
}

// All requests of the process share the downloaded keys.
const firebasePublicKeys = createRemoteJWKSet(
  new URL(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com",
  ),
);

export class FirebaseTokenService implements FirebaseTokenServiceInterface {
  constructor(private readonly deps: { projectId: string | undefined }) {}

  verifyIdToken(idToken: string): Effect.Effect<string, unknown> {
    return Effect.gen({ self: this }, function* () {
      const normalizedToken = idToken?.trim();
      if (!normalizedToken) {
        return yield* Effect.fail(new Error("A Firebase ID token is required"));
      }

      const projectId = yield* Effect.try({
        try: () => this.requireProjectId(),
        catch: (error) => error,
      });
      const expectedIssuer = `https://securetoken.google.com/${projectId}`;
      const { payload } = yield* attempt(() =>
        jwtVerify(normalizedToken, firebasePublicKeys, {
          audience: projectId,
          issuer: expectedIssuer,
          algorithms: ["RS256"],
        }),
      );
      const uid = payload.sub?.trim();

      if (
        !uid ||
        payload?.iss !== expectedIssuer ||
        payload.aud !== projectId
      ) {
        return yield* Effect.fail(new Error("Invalid Firebase ID token"));
      }

      return uid;
    });
  }

  private requireProjectId(): string {
    const projectId = this.deps.projectId?.trim();
    if (!projectId) {
      throw new Error("V1 Firebase authentication is not configured");
    }
    if (projectId !== MEMEX_V1_FIREBASE_PROJECT_ID) {
      throw new Error("V1 Firebase authentication is misconfigured");
    }
    return MEMEX_V1_FIREBASE_PROJECT_ID;
  }
}
