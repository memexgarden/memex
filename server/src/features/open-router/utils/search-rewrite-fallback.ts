import { isProviderNotConfiguredError } from "@app/common/features/self-hosting/types";
import { OpenRouterApiError } from "../types";

export function shouldAttemptSearchRewriteFallback(error: unknown): boolean {
  if (isProviderNotConfiguredError(error, "openrouter")) {
    return false;
  }
  if (
    error instanceof OpenRouterApiError &&
    (error.status === 401 || error.status === 402 || error.status === 403)
  ) {
    return false;
  }
  return true;
}
