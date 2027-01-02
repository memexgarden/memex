import { expect, it } from "vitest";
import { linkedInPostKey } from "../../core/utils/linkedin-post-aliases";
import { extractLinkedInPostSaveDataFromHtml } from "../handlers/get-linkedin-post-data";
import {
  LINKEDIN_XUELAI_ROBIN_WANG_QUOTE_POST_URL,
  loadLinkedInXuelaiRobinWangQuoteHtmlFixture,
} from "../testing/fixtures";

it.each([
  [
    "/feed/update/urn:li:share:7475148172114284544/",
    "linkedin:share:7475148172114284544",
  ],
  [
    "/posts/shawn-chauhan_a-team-of-cheap-ai-models-just-matched-a-activity-7475148172953157632-_8eK",
    "linkedin:activity:7475148172953157632",
  ],
  ["urn:li:share:7475148172114284544", "linkedin:share:7475148172114284544"],
  [
    "linkedIn:https://www.linkedin.com/feed/update/urn:li:activity:7475148172953157632/?trk=foo",
    "linkedin:activity:7475148172953157632",
  ],
  [
    "https://linkedin.com/feed/update/urn%3Ali%3AugcPost%3A123",
    "linkedin:ugcpost:123",
  ],
  [
    LINKEDIN_XUELAI_ROBIN_WANG_QUOTE_POST_URL,
    "linkedin:activity:7474903468013703168",
  ],
  ["https://example.org/posts/a-activity-123-abc", null],
  ["https://www.linkedin.com/in/me?next=urn:li:share:123", null],
  ["https://www.linkedin.com.evil.example/feed/update/urn:li:share:123", null],
  ["urn:li:share:123junk", null],
  ["urn:li:person:123", null],
])("reads only the post in %s", (input, key) =>
  expect(linkedInPostKey(input!)).toBe(key),
);

it("reads only the outer card of a reshare", () => {
  const post = extractLinkedInPostSaveDataFromHtml({
    url: LINKEDIN_XUELAI_ROBIN_WANG_QUOTE_POST_URL,
    html: loadLinkedInXuelaiRobinWangQuoteHtmlFixture(),
  });
  expect(post.aliasKeys?.sort()).toEqual([
    "linkedin:activity:7474903468013703168",
    "linkedin:share:7474903466709131264",
  ]);
});
