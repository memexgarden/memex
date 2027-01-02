import { expect, it } from "vitest";
import { normalizeDashboardEvent } from "./event-router";

it.each(["hybrid", "lexical"])(
  "keeps the %s library mode on a search route request",
  (searchMode) => {
    const commands = normalizeDashboardEvent({
      type: "dashboardRouteRequested",
      route: "search",
      searchMode,
    });

    expect(commands).toMatchObject([
      { type: "openRoute", request: { route: "search", searchMode } },
    ]);
  },
);

it.each([
  ["search", "page"],
  ["search", "ask"],
  ["notes", "hybrid"],
])("ignores an unrelated mode on the %s route (%s)", (route, searchMode) => {
  const [command] = normalizeDashboardEvent({
    type: "dashboardRouteRequested",
    route,
    searchMode,
  });

  if (command?.type !== "openRoute") throw new Error("Expected an open route");
  expect(command.request.route).toBe(route);
  expect(command.request.searchMode).toBeUndefined();
});
