/**
 * An OpenRouter key that nobody owns. Only the fake OpenRouter of a test
 * backend (`fake-openrouter/`) accepts it. The launcher gives it to the
 * backend, and a scenario types it into the app to connect OpenRouter.
 */
export const FAKE_OPENROUTER_KEY = "openrouter-key-of-the-test-backends";

export const X_REPLAY_ORIGIN = "https://social.invalid";
export const xReplaySettings = [
  "MEMEX_SOCIAL_PROVIDER_MODE=memex",
  "MEMEX_SOCIAL_PROVIDER_OPERATIONS=x-post,x-profile",
  `MEMEX_SOCIAL_API_URL=${X_REPLAY_ORIGIN}`,
  "MEMEX_SOCIAL_RAPIDAPI_HOST=",
  "MEMEX_SOCIAL_API_KEY=recorded-post-only",
];
