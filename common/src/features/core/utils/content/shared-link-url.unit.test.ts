import { expect, it } from "vitest";
import {
  buildSharedExternalUrlPath,
  isPdfLink,
  parseSharedLinkUrl,
} from "./shared-link-url";

const PDF_URL = "https://openreview.net/pdf?id=a1&name=main";
const ORIGIN = "https://memex.test";

it("keeps the whole address of a page that is known to be a PDF", () => {
  const path = buildSharedExternalUrlPath({
    url: PDF_URL,
    mode: "notes",
    isPdf: true,
  });
  const link = new URL(path, ORIGIN);
  expect(isPdfLink(link.searchParams)).toBe(true);
  expect(parseSharedLinkUrl(link.href)).toMatchObject({ url: PDF_URL });
});

it("still removes the query of any other shared page", () => {
  const path = buildSharedExternalUrlPath({ url: PDF_URL, mode: "notes" });
  const link = new URL(path, ORIGIN);
  expect(isPdfLink(link.searchParams)).toBe(false);
  expect(parseSharedLinkUrl(link.href)).toMatchObject({
    url: "https://openreview.net/pdf",
  });
});
