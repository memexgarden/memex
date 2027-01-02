import { expect, it } from "vitest";
import { getAttributeFromTag } from "./get-attribute-from-tag";

it.each([
  ["a longer name", '<link data-href="/a" href="/b">', "href", "/b"],
  ["text in a value", `<meta title="content='a'" content="b">`, "content", "b"],
  ["only a longer name", '<link data-href="/a">', "href", undefined],
  ["another case", "<META CONTENT='It is \"on\"'>", "content", 'It is "on"'],
  ["spaces", '<meta content = "a\nb" />', "content", "a\nb"],
  ["an empty value", '<meta content="">', "content", undefined],
])("reads the attribute with the exact name: %s", (_, tag, name, value) => {
  expect(getAttributeFromTag(tag, name)).toBe(value);
});
