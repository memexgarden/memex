import { renderBookResultCardContent } from "../content-types/book";
import { renderChatThreadResultCardContent } from "../content-types/chat-thread";
import { renderImageResultCardContent } from "../content-types/image";
import {
  renderInstagramProfileResultCardContent,
  renderInstagramResultCardContent,
} from "../content-types/instagram";
import {
  renderLinkedInProfileResultCardContent,
  renderLinkedInResultCardContent,
} from "../content-types/linkedin";
import { renderLinkedInCompanyResultCardContent } from "../content-types/linkedin-company";
import { renderPdfResultCardContent } from "../content-types/pdf";
import { renderPendingUrlImportCardContent } from "../content-types/pending-url-import-card";
import {
  renderRumbleChannelResultCardContent,
  renderRumbleResultCardContent,
} from "../content-types/rumble";
import { renderSocialPostResultCardContent } from "../content-types/social";
import { renderSubredditProfileResultCardContent } from "../content-types/subreddit-profile";
import { renderSubstackPublicationResultCardContent } from "../content-types/substack-publication";
import { renderTwitterProfileResultCardContent } from "../content-types/twitter-profile";
import { renderYoutubeResultCardContent } from "../content-types/video";
import { renderTiktokResultCardContent } from "../content-types/video-text";
import { renderWebResultCardContent } from "../content-types/web";
import { renderYoutubeChannelResultCardContent } from "../content-types/youtube-channel";
import type {
  ContentTypeRenderParams,
  ContentTypeRenderSpec,
} from "../content-types/render-spec";

/**
 * The body of each content type except notes and highlights. It is a lazy
 * module, so a list of notes does not load the cards of the other types.
 */
export const renderContentTypeBody = (
  params: ContentTypeRenderParams,
): ContentTypeRenderSpec => {
  if (
    params.isPendingSearchEntry &&
    !params.shouldRenderPendingSearchEntryEntity &&
    params.entity.type !== "image"
  ) {
    return renderPendingUrlImportCardContent(params);
  }
  switch (params.entity.type) {
    case "web":
    case "substack":
    case "chatgpt":
    case "claude":
      return renderWebResultCardContent(params);
    case "book":
    case "audiobook":
      return renderBookResultCardContent(params);
    case "pdf":
      return renderPdfResultCardContent(params);
    case "youtube":
    case "youtubeShorts":
      return renderYoutubeResultCardContent(params);
    case "tiktok":
      return renderTiktokResultCardContent(params);
    case "rumble":
      return renderRumbleResultCardContent(params);
    case "rumbleChannel":
      return renderRumbleChannelResultCardContent(params);
    case "twitterProfile":
      return renderTwitterProfileResultCardContent(params);
    case "youtubeChannel":
      return renderYoutubeChannelResultCardContent(params);
    case "subreddit":
      return renderSubredditProfileResultCardContent(params);
    case "instagram":
      return renderInstagramResultCardContent(params);
    case "instagramProfile":
      return renderInstagramProfileResultCardContent(params);
    case "twitter":
    case "reddit":
    case "facebook":
      return renderSocialPostResultCardContent(params);
    case "image":
      return renderImageResultCardContent(params);
    case "linkedin":
      return renderLinkedInResultCardContent(params);
    case "linkedinProfile":
      return renderLinkedInProfileResultCardContent(params);
    case "linkedinCompany":
      return renderLinkedInCompanyResultCardContent(params);
    case "substackPublication":
      return renderSubstackPublicationResultCardContent(params);
    case "chatThread":
      return renderChatThreadResultCardContent(params);
    default:
      return {};
  }
};
