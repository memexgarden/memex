import { Effect } from "effect";
import type { CryptoServiceInterface } from "../../core/services/types";

type Digest = Pick<CryptoServiceInterface, "digest">;

const SELF_HOSTED_PREFIX = "self-hosted-";
const DELETION_KEY_BYTES = 32;

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

const hash = (
  cryptoService: Digest,
  text: string,
): Effect.Effect<string, unknown> =>
  Effect.tryPromise({
    try: () => cryptoService.digest("SHA-256", new TextEncoder().encode(text)),
    catch: (error) => error,
  }).pipe(Effect.map((digest) => toHex(new Uint8Array(digest))));

/**
 * The code that stands for an account of hosted Memex in PostHog. It is
 * one-way: PostHog cannot read the account from it. Memex can make it again
 * from an account, which account deletion needs, so the data is pseudonymous,
 * not anonymous.
 */
export const createHostedAnalyticsId = (
  cryptoService: Digest,
  userId: string,
): Effect.Effect<string, unknown> =>
  hash(cryptoService, `memex-product-analytics:v1:${userId}`);

/** The code of an account on another server. It says nothing about the account. */
export const createSelfHostedAnalyticsId = (
  cryptoService: Digest,
  deletionKey: string,
): Effect.Effect<string, unknown> =>
  hash(
    cryptoService,
    `memex-product-analytics:self-hosted:v1:${deletionKey}`,
  ).pipe(Effect.map((code) => SELF_HOSTED_PREFIX + code));

export const createDeletionKey = (
  cryptoService: Pick<CryptoServiceInterface, "randomBytes">,
): string => toHex(cryptoService.randomBytes(DELETION_KEY_BYTES));

export const isDeletionKey = (value: unknown): value is string =>
  typeof value === "string" &&
  new RegExp(`^[0-9a-f]{${DELETION_KEY_BYTES * 2}}$`).test(value);
