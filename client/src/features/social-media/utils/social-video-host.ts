import { isHostOnDomain } from "@app/common/features/core/utils/url-utils/url-host";

export type SocialVideoPostType =
  "tiktok" | "instagram" | "facebook" | "linkedin" | "reddit";

const SOCIAL_VIDEO_HOSTS: [string, SocialVideoPostType][] = [
  ["tiktok.com", "tiktok"],
  ["instagram.com", "instagram"],
  ["facebook.com", "facebook"],
  ["linkedin.com", "linkedin"],
  ["reddit.com", "reddit"],
];

/** Every tab of the browser holds this test, so it has no other imports. */
export function getSocialVideoPostTypeForHost(
  hostname: string,
): SocialVideoPostType | null {
  return (
    SOCIAL_VIDEO_HOSTS.find(([domain]) =>
      isHostOnDomain(hostname, domain),
    )?.[1] ?? null
  );
}
