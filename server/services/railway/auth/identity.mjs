import { AsyncLocalStorage } from "node:async_hooks";
import { Cause, Effect, Exit } from "effect";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import {
  anonymous,
  bearer,
  genericOAuth,
  oneTimeToken,
  twoFactor,
} from "better-auth/plugins";
import { attempt } from "./operation.mjs";
import { verifyFirebasePassword } from "./firebase-password.mjs";
import { providerTimeLimit } from "./provider-requests.mjs";
import {
  SignUpPolicyError,
  signUpClosedApiError,
  signUpUnavailableApiError,
} from "./signup-policy.mjs";

const socialSignIn = (path) =>
  path === "/callback/:id" || path === "/sign-in/social";
const verifiesSecondFactor = (path) =>
  path === "/two-factor/verify-totp" ||
  path === "/two-factor/verify-backup-code";

function memexTwoFactor() {
  const plugin = twoFactor({ issuer: "Memex", allowPasswordless: true });
  // Use the same single-use, attempt-limited challenge for provider callbacks
  // and password sign-ins. The pinned plugin normally gates just passwords.
  const [challenge] = plugin.hooks.after;
  plugin.hooks.after = [
    {
      ...challenge,
      matcher: (ctx) => challenge.matcher(ctx) || socialSignIn(ctx.path),
    },
    {
      matcher: (ctx) =>
        challenge.matcher(ctx) ||
        socialSignIn(ctx.path) ||
        verifiesSecondFactor(ctx.path),
      handler: createAuthMiddleware(async (ctx) => {
        if (ctx.context.returned?.twoFactorRedirect) {
          ctx.context.responseHeaders?.delete("location");
          ctx.context.responseHeaders?.delete("set-auth-token");
          return;
        }
        // A challenge leaves newSession null. A surviving 2FA session
        // was either explicitly verified or admitted by BA's signed,
        // server-recorded trusted-device check. Never set this on input.
        const authenticated = ctx.context.newSession;
        if (authenticated?.user.twoFactorEnabled) {
          await ctx.context.internalAdapter.updateSession(
            authenticated.session.token,
            {
              memexMfaVerified: true,
            },
          );
        }
      }),
    },
  ];
  return plugin;
}

export const reservedEmail = (email) =>
  typeof email === "string" &&
  (/@[^@]*\.invalid$/i.test(email.trim()) ||
    /^(?:anonymous|agent)-[0-9a-f-]{36}@memex\.garden$/i.test(email.trim()));

// The metadata and share-invite key of the current sign-up request. Better Auth
// stores the metadata with the account, so a failure leaves neither and a retry works.
export const signUpContext = new AsyncLocalStorage();

const NON_CREATING_PATHS = new Set([
  "/get-session",
  "/sign-out",
  "/sign-in/email",
  "/request-password-reset",
  "/reset-password",
  "/send-verification-email",
]);

const CONVERSION_PATHS = new Set([
  "/link-social",
  "/change-email",
  "/change-password",
]);

export async function createIdentity({
  pool,
  matchesLegacyPassword,
  needsEmailConfirmation,
  signUpPolicy,
  runSignUpCheck,
  publicOrigin,
  secret,
  providers = [],
  socialProviders = {},
  trustedOrigins = [],
  sendResetPassword,
  sendVerificationEmail,
  requireEmailVerification = false,
}) {
  if (typeof secret !== "string" || Buffer.byteLength(secret) < 32) {
    throw new Error(
      "Better Auth needs an instance-specific secret of at least 32 bytes",
    );
  }
  if (requireEmailVerification && !sendVerificationEmail) {
    throw new Error("Email verification requires an email delivery service");
  }
  const password = {
    hash: hashPassword,
    async verify({ hash, password }) {
      if (hash.startsWith("$fbscrypt$"))
        return verifyFirebasePassword(hash, password);
      if (!/^\$2[aby]\$/.test(hash)) return verifyPassword({ hash, password });
      return matchesLegacyPassword({ password, hash });
    },
  };
  const precheckedSignUp = new WeakMap();
  const keyOf = (ctx) => ctx?.request ?? ctx;

  // Better Auth needs the original policy error to preserve its HTTP status.
  const checkPolicy = (work) => runSignUpCheck(Effect.exit(work));

  function mapPolicyFailure(cause) {
    const failure = Cause.squash(cause);
    return failure instanceof SignUpPolicyError
      ? failure.toApiError()
      : failure;
  }

  async function evaluatePolicy() {
    const exit = await checkPolicy(signUpPolicy.assertSignUpOpen());
    if (Exit.isSuccess(exit)) return { allowed: true };
    return { allowed: false, error: mapPolicyFailure(exit.cause) };
  }

  async function prepareCreate(options) {
    const exit = await checkPolicy(signUpPolicy.prepareUserCreate(options));
    if (Exit.isSuccess(exit)) return { ok: true, state: exit.value };
    return { ok: false, error: mapPolicyFailure(exit.cause) };
  }

  async function recheckCreate(prepared) {
    if (prepared && !prepared.ok) throw prepared.error;
    const exit = await checkPolicy(
      attempt(() => instance.$context).pipe(
        Effect.flatMap(({ internalAdapter }) =>
          signUpPolicy.recheckAtUserCreate(prepared?.state, internalAdapter),
        ),
      ),
    );
    if (Exit.isFailure(exit)) throw mapPolicyFailure(exit.cause);
  }

  let instance;
  instance = betterAuth({
    appName: "Memex",
    baseURL: publicOrigin,
    basePath: "/api/auth",
    secret,
    database: pool,
    trustedOrigins: [publicOrigin, ...trustedOrigins],
    advanced: { database: { generateId: "uuid" } },
    telemetry: { enabled: false },
    emailAndPassword: {
      enabled: true,
      password,
      requireEmailVerification,
      revokeSessionsOnPasswordReset: true,
      ...(sendResetPassword && { sendResetPassword }),
    },
    ...(sendVerificationEmail && {
      emailVerification: { sendVerificationEmail },
    }),
    session: {
      cookieCache: { enabled: false },
      additionalFields: {
        memexProvider: { type: "string", required: false, input: false },
        memexMfaVerified: {
          type: "boolean",
          required: false,
          input: false,
          defaultValue: false,
        },
      },
    },
    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        disableImplicitLinking: true,
        allowDifferentEmails: true,
        trustedProviders: [
          ...providers.map((provider) => provider.providerId),
          "twitter",
        ],
      },
    },
    user: {
      changeEmail: { enabled: true },
      additionalFields: {
        user_metadata: {
          type: "json",
          required: false,
          input: false,
          returned: false,
        },
      },
    },
    socialProviders,
    plugins: [
      anonymous({ disableDeleteAnonymousUser: true }),
      ...(providers.length ? [genericOAuth({ config: providers })] : []),
      providerTimeLimit(),
      memexTwoFactor(),
      bearer({ requireSignature: true }),
      // Sign-in links (sign-in-link.mjs). Its HTTP endpoints are not
      // routed; Memex Auth calls them through auth.api only.
      oneTimeToken({
        expiresIn: 5,
        storeToken: "hashed",
        disableClientRequest: true,
        disableSetSessionCookie: true,
      }),
    ],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (signUpPolicy) {
          if (
            ctx.path === "/sign-up/email" ||
            ctx.path === "/sign-in/anonymous"
          ) {
            const context = signUpContext.getStore();
            const prepared = await prepareCreate({
              anonymous: ctx.path === "/sign-in/anonymous",
              sharedInviteKey: context?.sharedInviteKey ?? "",
            });
            if (!prepared.ok) throw prepared.error;
            if (!prepared.state.allowed) throw signUpClosedApiError();
            precheckedSignUp.set(keyOf(ctx), prepared);
          } else if (CONVERSION_PATHS.has(ctx.path)) {
            if (
              ctx.headers?.get("authorization") ||
              ctx.headers?.get("cookie")
            ) {
              let session;
              try {
                session = await instance.api.getSession({
                  headers: ctx.headers,
                });
              } catch (error) {
                if (error instanceof APIError && error.statusCode === 401) {
                  session = null;
                } else {
                  throw signUpUnavailableApiError();
                }
              }
              if (session?.user?.isAnonymous) {
                const decision = await evaluatePolicy();
                if (!decision.allowed) throw decision.error;
              }
            }
          } else if (
            !NON_CREATING_PATHS.has(ctx.path) &&
            !ctx.path.startsWith("/two-factor/") &&
            !ctx.path.startsWith("/one-time-token/")
          ) {
            // Pre-check DB admin state before any transaction starts so
            // user.create.before never needs a second pool connection.
            precheckedSignUp.set(
              keyOf(ctx),
              await prepareCreate({ anonymous: false }),
            );
          }
        }
        const credentialEmail =
          ctx.path === "/change-email" ? ctx.body?.newEmail : ctx.body?.email;
        if (
          (ctx.path === "/sign-up/email" || ctx.path === "/change-email") &&
          reservedEmail(credentialEmail)
        ) {
          throw new APIError("BAD_REQUEST", {
            message: "Enter a deliverable email address",
          });
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          async before(_user, ctx) {
            if (signUpPolicy) {
              const key = keyOf(ctx);
              const prepared = key && precheckedSignUp.get(key);
              await recheckCreate(prepared);
            }
            const metadata = signUpContext.getStore()?.userMetadata;
            return metadata && { data: { user_metadata: metadata } };
          },
        },
      },
      session: {
        create: {
          async before(session, ctx) {
            if (ctx?.path === "/sign-in/email") {
              if (await needsEmailConfirmation(session.userId)) {
                throw new APIError("FORBIDDEN", {
                  code: "EMAIL_NOT_VERIFIED",
                  message: "Confirm your email before signing in",
                });
              }
            }
            return { data: session };
          },
        },
      },
    },
  });
  return instance;
}
