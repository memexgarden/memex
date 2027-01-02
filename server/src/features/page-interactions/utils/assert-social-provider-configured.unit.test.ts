import { resolveUserXApiAccess } from "../../twitter/utils/user-x-api-access";
import { describe, expect, it, vi } from "vitest";
import { Effect, Exit } from "effect";
import {
  ProviderNotConfiguredError,
  SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
} from "@app/common/features/self-hosting/types";
import { createErrorResponse } from "../../../../functions/_shared/error-response";
import {
  resolveSocialContentProviderConfig,
  SocialContentProviderError,
} from "../../social-content/utils/provider-config";
import { SocialContentProviderService } from "../../social-content/services/social-content-provider-service";
import { providerResponseTape } from "../../core/live/provider-response-tape";
import { ensureSocialProviderConfiguredForSave } from "./assert-social-provider-configured";
import { hydrateYoutubeVideoForSave } from "./hydrate-youtube-content-for-save";
import { hydrateTwitterPostForSave } from "./hydrate-twitter-content-for-save";

function createProviderService(env: Record<string, string | undefined>) {
  return new SocialContentProviderService({
    config: resolveSocialContentProviderConfig((key) => env[key]),
    responseTape: providerResponseTape,
  });
}

describe("social provider not configured guard", () => {
  it("returns a typed Effect failure (not a defect) when disabled and no stored copy exists", async () => {
    const socialContent = createProviderService({
      MEMEX_SOCIAL_PROVIDER_MODE: "disabled",
    });
    const deps = {
      userId: "user-1",
      services: { socialContent },
      storage: {
        pageInteractions: {
          getContentEntityByExternalId: async () => null,
          loadSharedTwitterContentEntity: async () => null,
        },
      },
    } as never;

    const exit = await Effect.runPromiseExit(
      ensureSocialProviderConfiguredForSave(
        { data: { type: "youtube", external_id: "dQw4w9WgXcQ" } } as never,
        deps,
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const error = exit.cause.reasons[0];
      expect(error._tag).toBe("Fail");
      if (error._tag === "Fail") {
        expect(error.error).toBeInstanceOf(ProviderNotConfiguredError);
        const response = createErrorResponse(error.error, {});
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({
          errorCode: SOCIAL_PROVIDER_NOT_CONFIGURED_ERROR_CODE,
        });
      }
    }
  });

  it("allows YouTube and X when rapidapi, socialcrawl, or memex is configured", async () => {
    for (const env of [
      { MEMEX_SOCIAL_PROVIDER_MODE: "rapidapi", RAPIDAPI_KEY: "key" },
      { MEMEX_SOCIAL_PROVIDER_MODE: "socialcrawl", SOCIALCRAWL_API_KEY: "key" },
      { MEMEX_SOCIAL_PROVIDER_MODE: "memex" },
    ]) {
      const socialContent = createProviderService(env);
      await expect(
        Effect.runPromise(
          ensureSocialProviderConfiguredForSave(
            { data: { type: "youtube", external_id: "dQw4w9WgXcQ" } } as never,
            { services: { socialContent } } as never,
          ),
        ),
      ).resolves.toBeUndefined();
      await expect(
        Effect.runPromise(
          ensureSocialProviderConfiguredForSave(
            { data: { type: "twitter", external_id: "20" } } as never,
            { services: { socialContent } } as never,
          ),
        ),
      ).resolves.toBeUndefined();
    }
  });

  it("allows X posts and profiles under MEMEX_SOCIAL_PROVIDER_MODE=public when the user has own X keys, but refuses without them", async () => {
    const socialContent = createProviderService({
      MEMEX_SOCIAL_PROVIDER_MODE: "public",
    });

    const withOwnKeys = {
      userId: "user-1",
      services: { socialContent },
      twitterWorkflow: { resolveUserXApiAccess },
      storage: {
        twitterCredentials: {
          getCredentialsForDispatch: async () => ({
            status: { configured: true, valid: true },
            credentials: { bearerToken: "user-x-bearer" },
          }),
        },
      },
    } as never;

    await expect(
      Effect.runPromise(
        ensureSocialProviderConfiguredForSave(
          { data: { type: "twitter", external_id: "20" } } as never,
          withOwnKeys,
        ),
      ),
    ).resolves.toBeUndefined();
    await expect(
      Effect.runPromise(
        ensureSocialProviderConfiguredForSave(
          { data: { type: "twitterProfile", external_id: "nasa" } } as never,
          withOwnKeys,
        ),
      ),
    ).resolves.toBeUndefined();

    const withoutOwnKeys = {
      userId: "user-1",
      services: { socialContent },
      twitterWorkflow: { resolveUserXApiAccess },
      storage: {
        twitterCredentials: {
          getCredentialsForDispatch: async () => ({
            status: { configured: false, valid: false },
            credentials: null,
          }),
        },
        pageInteractions: {
          getContentEntityByExternalId: async () => null,
          loadSharedTwitterContentEntity: async () => null,
        },
      },
    } as never;

    await expect(
      Effect.runPromise(
        ensureSocialProviderConfiguredForSave(
          { data: { type: "twitter", external_id: "20" } } as never,
          withoutOwnKeys,
        ),
      ),
    ).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });

  it("maps not_configured during hydration to ProviderNotConfiguredError without Sentry", async () => {
    const captureException = vi.fn();
    const deps = {
      services: { backendSentry: { captureException } },
      youtubeSaveEnrichmentWorkflow: {
        getYoutubeMetadataAndTranscriptForSave: () =>
          Effect.fail(
            new SocialContentProviderError({
              code: "not_configured",
              message: "Social-content acquisition is not configured",
            }),
          ),
      },
      socialSaveWorkflow: {
        getTweetSaveData: () =>
          Effect.fail(
            new SocialContentProviderError({
              code: "not_configured",
              message: "Social-content acquisition is not configured",
            }),
          ),
      },
    } as never;

    await expect(
      Effect.runPromise(
        hydrateYoutubeVideoForSave({
          payload: { data: { type: "youtube", external_id: "dQw4w9WgXcQ" } },
          contentType: "youtube",
          entityData: { type: "youtube", external_id: "dQw4w9WgXcQ" },
          externalId: "dQw4w9WgXcQ",
          existingEntity: null,
          authUserId: "user-1",
          saveReferencedContent: vi.fn() as never,
          deps,
        } as never),
      ),
    ).rejects.toBeInstanceOf(ProviderNotConfiguredError);
    expect(captureException).not.toHaveBeenCalled();

    await expect(
      Effect.runPromise(
        hydrateTwitterPostForSave({
          payload: { data: { type: "twitter", external_id: "20" } },
          contentType: "twitter",
          entityData: { type: "twitter", external_id: "20" },
          externalId: "20",
          existingEntity: null,
          storedEntity: null,
          shouldRefreshMetadata: false,
          incomingTwitterMedia: [],
          authUserId: "user-1",
          saveReferencedContent: vi.fn() as never,
          deps,
        } as never),
      ),
    ).rejects.toBeInstanceOf(ProviderNotConfiguredError);
  });

  it("keeps the retryable message for a temporary YouTube failure when configured", async () => {
    const captureException = vi.fn();
    const deps = {
      services: {
        backendSentry: { captureException },
        youtube: {
          checkVideoAvailability: () =>
            Effect.succeed({ status: "unknown" as const }),
        },
      },
      youtubeSaveEnrichmentWorkflow: {
        getYoutubeMetadataAndTranscriptForSave: () =>
          Effect.fail(
            new SocialContentProviderError({
              code: "provider_unavailable",
              message: "Upstream 503",
            }),
          ),
      },
    } as never;

    await expect(
      Effect.runPromise(
        hydrateYoutubeVideoForSave({
          payload: { data: { type: "youtube", external_id: "dQw4w9WgXcQ" } },
          contentType: "youtube",
          entityData: { type: "youtube", external_id: "dQw4w9WgXcQ" },
          externalId: "dQw4w9WgXcQ",
          existingEntity: null,
          authUserId: "user-1",
          saveReferencedContent: vi.fn() as never,
          deps,
        } as never),
      ),
    ).rejects.toThrow(
      "Couldn't save this video right now. Please try again later.",
    );
    expect(captureException).toHaveBeenCalledOnce();
  });
});
