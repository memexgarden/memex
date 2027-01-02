import { expect, it } from "vitest";
import { hasCommaUrlList } from "./comma-url-list";

const mdn = "https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal";
const map = "https://www.google.com/maps/@52.5200,13.4050,15z";

it.each([
  `${mdn}, ${map}`,
  `${mdn},${map}`,
  "example.org, example.com",
  "example.org,example.com",
  "example.org,example.com,example.net/a,b.html",
  "https://example.org,example.com",
])("finds several links in %j", (line) => {
  expect(hasCommaUrlList([line])).toBe(true);
});

it.each([
  map,
  "https://example.org/a,b.html",
  "example.org/a,b.html",
  "https://example.org?tags=a,b.com",
  "https://example.org#a,b.com",
  "example.org",
])("keeps %j as one link", (line) => {
  expect(hasCommaUrlList([line])).toBe(false);
});
