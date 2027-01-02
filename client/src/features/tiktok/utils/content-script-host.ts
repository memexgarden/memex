import { isHostOnDomain } from "@app/common/features/core/utils/url-utils/url-host";

/** Every page of TikTok can show a video or the menu of one. */
export function isTikTokHost(location: Pick<Location, "hostname">): boolean {
  return isHostOnDomain(location.hostname, "tiktok.com");
}
