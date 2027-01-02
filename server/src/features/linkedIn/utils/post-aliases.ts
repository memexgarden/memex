import { postKeys } from "../../core/utils/linkedin-post-aliases";
import { getHtmlAttribute } from "./linkedin-json-ld";

export function outerPostKeys(
  html: string,
  posting: Record<string, unknown>,
  url: string,
) {
  const card =
    html.match(
      /<article\b[^>]*\bmain-feed-activity-card-with-comments\b[^>]*>/i,
    )?.[0] ?? "";
  const canonical =
    html.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/i)?.[0] ?? "";
  return postKeys(
    url,
    posting["@id"],
    posting.id,
    posting.url,
    posting.embedUrl,
    getHtmlAttribute(canonical, "href"),
    getHtmlAttribute(card, "data-activity-urn"),
    getHtmlAttribute(card, "data-attributed-urn"),
  );
}
