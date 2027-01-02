import { MemexServicesError } from "../../memex-services/types";
import {
  OpenRouterApiError,
  type OpenRouterServiceInterface,
} from "../../open-router/types";

// Failures of other services reach a stage only as their message.
const TEMPORARY_MESSAGE =
  /timed out|fetch failed|failed to send a request|internal server error|econnreset|socket hang up/i;

function getStatus(error: unknown): number | null {
  const status =
    error !== null && typeof error === "object" && "status" in error
      ? error.status
      : null;
  return typeof status === "number" ? status : null;
}

/** OpenRouter also answers 402 when the running requests use up the balance. */
export function isCreditFailure(error: unknown): boolean {
  return (
    getStatus(error) === 402 ||
    (error instanceof MemexServicesError &&
      error.errorCode === "MEMEX_SERVICES_INSUFFICIENT_CREDITS")
  );
}

export function paidWithUserKey(error: unknown): boolean {
  return error instanceof OpenRouterApiError && error.usedUserKey;
}

export function isTemporaryFailure(error: unknown): boolean {
  const status = getStatus(error);
  if (status !== null) return status === 408 || status === 429 || status >= 500;
  return error instanceof Error && isTemporaryFailureMessage(error.message);
}

export function isTemporaryFailureMessage(message: string): boolean {
  return TEMPORARY_MESSAGE.test(message);
}

/**
 * Reports each failed call. The stages keep only a message, or index an item
 * partly and carry on, so their result does not show why a call failed.
 */
export function observeOpenRouterFailures(
  openRouter: OpenRouterServiceInterface,
  onFailure: (error: unknown) => void,
): OpenRouterServiceInterface {
  return new Proxy(openRouter, {
    get(target, name) {
      const member: unknown = Reflect.get(target, name, target);
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        const result: unknown = member.apply(target, args);
        if (result instanceof Promise) result.catch(onFailure);
        return result;
      };
    },
  });
}
