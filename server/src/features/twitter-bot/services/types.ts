import type { Effect } from "effect";

export type CreatePostParams = {
  text: string;
  inReplyToTweetId?: string;
};

export type { TwitterBotServiceInterface } from "../../social-content/services/types";

export interface TwitterBotBackgroundTaskServiceInterface {
  waitUntil(promise: Promise<unknown>): void;
}
