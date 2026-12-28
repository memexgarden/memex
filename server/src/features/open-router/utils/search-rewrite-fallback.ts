import { OpenRouterApiError } from "../types";

export function shouldAttemptSearchRewriteFallback(error: unknown): boolean {
  if (
    error instanceof Error &&
    error.message.includes("OpenRouter API key is required")
  ) {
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
