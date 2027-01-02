import type { Effect } from "effect";
import type {
  YoutubeVideoAvailability,
  YoutubeVideoAvailabilityOptions,
} from "../types";

export interface YoutubeServiceInterface {
  fetchChannelAvatar(
    avatarUrl: string,
  ): Effect.Effect<{ bytes: Uint8Array; contentType: string }, unknown>;
  checkVideoAvailability(
    videoId: string,
    options?: YoutubeVideoAvailabilityOptions,
  ): Effect.Effect<YoutubeVideoAvailability>;
}
