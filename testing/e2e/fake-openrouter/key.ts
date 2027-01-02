/**
 * An OpenRouter key that nobody owns. Only the fake OpenRouter of a test
 * backend (`fake-openrouter/`) accepts it. The launcher gives it to the
 * backend, and a scenario types it into the app to connect OpenRouter.
 */
export const FAKE_OPENROUTER_KEY = "openrouter-key-of-the-test-backends";

export const SOCIAL_REPLAY_ORIGIN = "https://social.invalid";
export const extensionSocialReplaySettings = [
  "MEMEX_SOCIAL_PROVIDER_MODE=memex",
  "MEMEX_SOCIAL_PROVIDER_OPERATIONS=x-post,x-profile,youtube-video,youtube-transcript,reddit-post,reddit-subreddit,youtube-channel,instagram-post,instagram-profile,facebook-post,tiktok-post,linkedin-post,linkedin-company,linkedin-profile,rumble-channel,rumble-video",
  `MEMEX_SOCIAL_API_URL=${SOCIAL_REPLAY_ORIGIN}`,
  "MEMEX_SOCIAL_RAPIDAPI_HOST=",
  "MEMEX_SOCIAL_API_KEY=recorded-post-only",
];
