/**
 * Own X keys that do not work: Settings says so, X sign-in keeps its profile.
 * On the isolated backend; only the answers of X are test doubles.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { createTestBackend } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { parseTwitterProfilePayload } from "../../social-content/utils/parse-twitter-profile-payload";
import { TestXSignInAuthService } from "../../twitter-bot/services/test-x-sign-in-auth-service";
import { createXAccount } from "../../twitter-bot/utils/test-twitter-bot-backend";

const KEYS_ERROR =
  "Your X API keys stopped working: Revoked. Update them in Settings.";

const recorded = parseTwitterProfilePayload(
  JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        "../../twitter/testing/profile-andrewyang.json",
      ),
      "utf8",
    ),
  ),
);

/** An account with a linked X profile and saved X keys that X revoked. */
async function setup() {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  const { id: userId } = await backend.createUser();
  // One X user belongs to one account.
  const xAccount = createXAccount();
  const { usersWorkflow } = setupDatabaseDeps({
    services: {
      ...createTestBackendServices({
        overrides: {
          twitter: {
            // Without a banner, so the sign-in also asks for the public profile.
            authenticatedUserProfile: {
              id: xAccount.id,
              name: recorded.author_name,
              username: xAccount.handle,
              description: recorded.description,
              profileImageUrl: null,
              profileBannerUrl: null,
            },
          },
        },
      }),
      authAdmin: new TestXSignInAuthService({
        stack: backend.stack,
        xAccount,
        fetch,
      }),
      logger: new MemoryLoggerService(),
    },
  });
  await backend.db.query(
    `update public.user_public_profiles
        set bio = 'Reads a lot', metadata = metadata || $2::jsonb
      where user_id = $1`,
    [userId, JSON.stringify({ x_com: { handle: xAccount.handle } })],
  );
  // Memex does not decrypt keys that X refused.
  await backend.db.query(
    `insert into public.model_provider_credentials
       (user_id, provider, api_key_ciphertext, api_key_iv, status, last_error_message)
     values ($1, 'x', '', '', 'invalid', 'Revoked')`,
    [userId],
  );
  return {
    userId,
    xAccount,
    xProfileSetup: usersWorkflow.xProfileSetup,
    readProfile: async () => {
      const { rows } = await backend.db.query(
        `select to_jsonb(account) as account, to_jsonb(profile) as profile
           from public.user_profiles account
           join public.user_public_profiles profile on profile.user_id = account.id
          where account.id = $1`,
        [userId],
      );
      return rows[0];
    },
  };
}

it.each([
  ["without a provider token", {}],
  [
    "with a provider token",
    { providerToken: "x-token", requireWorkingOwnKeys: true },
  ],
])(
  "fails a sync from Settings %s and keeps the saved profile",
  async (_name, input) => {
    const { userId, xProfileSetup, readProfile } = await setup();
    const before = await readProfile();
    expect(before.profile.bio).toBe("Reads a lot");

    await expect(
      runBoundaryEffect(xProfileSetup.sync({ input, userId })),
    ).rejects.toThrow(KEYS_ERROR);

    expect(await readProfile()).toEqual(before);
  },
);

it.each(["sync", "apply"] as const)(
  "stores the profile that X sign-in gave (%s)",
  async (operation) => {
    const { userId, xAccount, xProfileSetup, readProfile } = await setup();
    const providerToken = "x-token";

    await (operation === "sync"
      ? runBoundaryEffect(
          xProfileSetup.sync({ input: { providerToken }, userId }),
        )
      : runBoundaryEffect(xProfileSetup.apply({ userId, providerToken })));

    expect(await readProfile()).toMatchObject({
      account: { twitter_user_id: xAccount.id },
      profile: {
        bio: recorded.description,
        metadata: { x_com: { handle: xAccount.handle } },
      },
    });
  },
);
