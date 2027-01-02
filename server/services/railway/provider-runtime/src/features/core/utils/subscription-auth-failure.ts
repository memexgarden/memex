/**
 * Authentication failures, distinct from quota, transport, and provider errors.
 * A refresh that only failed says nothing about the login: a full disk or
 * another refresh at the same time gives the same words.
 */
export function subscriptionAuthenticationFailure(
  error: unknown,
  providerOutput = "",
): string | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = `${message}\n${providerOutput}`.toLowerCase();
  const terminal = [
    /\brefresh_token_(?:expired|revoked|invalid|invalidated|reused)\b/,
    /\binvalid_grant\b/,
    /refresh token[^\n]*(?:expired|revoked|invalidated|already (?:been )?used|reused|no longer valid)/,
    /oauth (?:session|token)[^\n]*(?:expired|revoked|invalid|invalidated|no longer valid)/,
    /failed to authenticate[^\n]*(?:expired|revoked|invalid|re-?authenticate|login)/,
  ].find((pattern) => pattern.test(normalized));
  const reason = terminal?.exec(normalized)?.[0];
  if (reason)
    return `The provider connection requires authentication: ${reason}.`;
  if (
    /\b(?:401|unauthorized|token_expired|invalid_token|authentication_error)\b/.test(
      normalized,
    ) ||
    /(?:access token|oauth (?:token|session)|subscription credentials)[^\n]*(?:expired|invalid|revoked)/.test(
      normalized,
    )
  ) {
    return "The provider rejected the current authentication credentials.";
  }
  if (
    /\b(?:not logged in|login required|authentication required|connection requires authentication|invalid api key|missing (?:api key|authentication credentials))\b/.test(
      message.toLowerCase(),
    )
  )
    return message;
  return undefined;
}
