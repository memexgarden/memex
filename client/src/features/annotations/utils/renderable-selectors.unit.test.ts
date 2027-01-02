import type {
  ContentEntity,
  SelectorEntity,
} from "@app/common/features/page-interactions/types";
import { expect, it } from "vitest";
import { getSelectorsForOpenPage } from "./renderable-selectors";

const page = (id: string) =>
  ({ id, type: "web", external_id: `address-${id}` }) as ContentEntity;
const selector = (id: string, target_id: string) =>
  ({ id, type: "selector", target_id }) as SelectorEntity;

it("leaves out the highlights of a page that the tab left", () => {
  const selectors = [
    selector("here", "open"),
    selector("there", "earlier"),
    selector("page-not-loaded", "unknown"),
  ];
  const contentEntities = { open: page("open"), earlier: page("earlier") };
  const ids = (currentContentEntityId: string | undefined) =>
    getSelectorsForOpenPage({
      contentEntities,
      currentContentEntityId,
      selectors,
    }).map(({ id }) => id);

  expect(ids("open")).toEqual(["here", "page-not-loaded"]);
  expect(ids("earlier")).toEqual(["there", "page-not-loaded"]);
  expect(ids(undefined)).toEqual(["page-not-loaded"]);
});
