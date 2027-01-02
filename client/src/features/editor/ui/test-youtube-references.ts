import { mapSharedContentIdDeterministicSync } from "@app/common/features/core/utils/content/content-id-policy";
import steveJobsVideo from "@/features/testing/fixtures/content-types/youtube-video-steve-jobs-boCM-3W6-Sk.json";
import type { YoutubeContentEntity } from "@app/common/features/page-interactions/types";

/** A saved video, built from the captured YouTube fixture. */
export const video: YoutubeContentEntity = {
  id: mapSharedContentIdDeterministicSync({
    type: "youtube",
    externalId: steveJobsVideo.videoId,
  }),
  type: "youtube",
  external_id: steveJobsVideo.videoId,
  url: steveJobsVideo.url,
  title: steveJobsVideo.videoInfo.title,
  description: steveJobsVideo.videoInfo.description,
  channel_id: steveJobsVideo.videoInfo.channel_id,
  channel_title: steveJobsVideo.videoInfo.channel_title,
  published_at: 0,
  created_at: 0,
  updated_at: 0,
};

export const videoMoment = (end?: number) => ({
  id: "moment",
  type: "selector" as const,
  selector_type: "media_range" as const,
  target_id: video.id,
  external_id: video.external_id,
  start_time: 12,
  end_time: end,
  color: 1,
  text: "",
  created_at: 0,
  updated_at: 0,
});
