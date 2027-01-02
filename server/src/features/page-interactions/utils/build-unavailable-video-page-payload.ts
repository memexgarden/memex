import {
  UNAVAILABLE_YOUTUBE_VIDEO_TITLE,
  YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE,
} from "@app/common/features/youtube/types";
import type { YoutubeVideoUnavailableError } from "../../youtube/types";
import type { SaveContentInputInternal } from "../logic/types";
import {
  getContentIdForUrl,
  normalizeUrl,
  type PageEntity,
  type SaveContentUrlInput,
} from "./save-content-entity-shared";

/** The video title in the title of a browser tab, without its message count. */
function getVideoTitle(tabTitle: string | undefined): string | undefined {
  const title = tabTitle
    ?.trim()
    .replace(/^\(\d+\+?\)\s*/, "")
    .replace(/(?:^|\s+)-\s*YouTube$/, "")
    .trim();
  return title && title !== "YouTube" ? title : undefined;
}

/**
 * An imported video that YouTube no longer has, as a page of its user alone.
 * It cannot be a video: that row is for everybody, and only YouTube can fill it.
 */
export function buildUnavailableVideoPagePayload(params: {
  payload: SaveContentInputInternal;
  source: SaveContentUrlInput["data"];
  error: YoutubeVideoUnavailableError;
}): SaveContentInputInternal {
  const { payload, source, error } = params;
  const title = getVideoTitle(source.title);
  // Without a video title, the description is the general one of YouTube.
  const description = title ? source.description?.trim() : undefined;
  return {
    ...payload,
    skipFetchHydration: true,
    data: {
      type: "web",
      external_id: getContentIdForUrl(source.url),
      url: source.url,
      normalized_url: normalizeUrl(source.url),
      title: title ?? UNAVAILABLE_YOUTUBE_VIDEO_TITLE,
      description: [error.message, description].filter(Boolean).join("\n\n"),
      created_at: payload.data.created_at,
      updated_at: payload.data.updated_at,
      migration_source: source.migration_source,
      public_web_scope: "user-scoped-web",
      public_web_detection_evidence: [
        {
          type: "public-fetch-failed",
          reason: error.message,
          reasonCode: YOUTUBE_VIDEO_UNAVAILABLE_ERROR_CODE,
        },
      ],
    } as Partial<PageEntity>,
  };
}
