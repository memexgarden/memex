import { describe, expect, it } from "vitest";
import { getImportableWebUrls, isCommaUrlList } from "./web-url-import";

const mdn = "https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal";
const map = "https://www.google.com/maps/@52.5200,13.4050,15z";

describe("web addresses in the search field", () => {
  it.each([
    { name: "one address per line", text: `${mdn}\n${map}` },
    // A text field turns each pasted line break into a space.
    { name: "lines that the field joined", text: `${mdn} ${map}` },
    { name: "a repeated address", text: `${mdn}\n${map}\n${mdn}` },
  ])("reads $name", ({ text }) => {
    expect(getImportableWebUrls(text)).toEqual([mdn, map]);
    expect(isCommaUrlList(text)).toBe(false);
  });

  it("keeps a comma that belongs to an address", () => {
    expect(getImportableWebUrls(map)).toEqual([map]);
    expect(isCommaUrlList(map)).toBe(false);
  });

  it.each([
    { name: "one address", text: `${mdn},`, urls: [mdn] },
    { name: "the last line", text: `${mdn}\n${map},`, urls: [mdn, map] },
    { name: "joined lines", text: `${mdn} ${map}, `, urls: [mdn, map] },
  ])("drops a comma at the end of $name", ({ text, urls }) => {
    expect(getImportableWebUrls(text)).toEqual(urls);
    expect(isCommaUrlList(text)).toBe(false);
  });

  it.each([`${mdn},${map}`, `${mdn}, ${map}`, `${mdn},\n${map}`])(
    "does not import the comma list %j",
    (text) => {
      expect(getImportableWebUrls(text)).toEqual([]);
      expect(isCommaUrlList(text)).toBe(true);
    },
  );

  it.each([
    "node.js next.js",
    "node.js, next.js",
    "memory, attention",
    `notes on ${mdn}`,
  ])("leaves the search %j alone", (text) => {
    expect(getImportableWebUrls(text)).toEqual([]);
    expect(isCommaUrlList(text)).toBe(false);
  });
});
