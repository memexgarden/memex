import { expect, it } from "vitest";
import { hasKnownTagList } from "./tag-picker-list-display-state";

const tree = {
  showsServerPage: false,
  hasServerPage: false,
  areFoldersLoaded: true,
  isWaitingForListMode: false,
  displayedNodeCount: 3,
};

it("shows the loaded folders and tags during the first read", () => {
  expect(hasKnownTagList(tree)).toBe(true);
  expect(hasKnownTagList({ ...tree, areFoldersLoaded: false })).toBe(false);
});

it("shows an empty library at once only when the first tag page is known", () => {
  const empty = { ...tree, displayedNodeCount: 0 };
  expect(hasKnownTagList(empty)).toBe(false);
  expect(hasKnownTagList({ ...empty, hasServerPage: true })).toBe(true);
});

it("waits for the first page of a list in the order of the server", () => {
  const list = { ...tree, showsServerPage: true };
  expect(hasKnownTagList(list)).toBe(false);
  expect(hasKnownTagList({ ...list, hasServerPage: true })).toBe(true);
});

it("waits for the saved list mode, which decides the order", () => {
  expect(
    hasKnownTagList({
      ...tree,
      hasServerPage: true,
      isWaitingForListMode: true,
    }),
  ).toBe(false);
});
