import { isUrlOnDomain } from "@app/common/features/core/utils/url-utils/url-host";

/** Every page of Instagram can have posts and videos. */
export function isInstagramPage({ href }: Pick<Location, "href">): boolean {
  return isUrlOnDomain(href, ["instagram.com"]);
}
