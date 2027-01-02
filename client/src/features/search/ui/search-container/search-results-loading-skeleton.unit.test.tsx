import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { calculateSearchResultsGridLayout } from "./grid-layout";
import { SearchResultsLoadingSkeleton } from "./search-results-loading-skeleton";

// Stylesheets that load later can repeat one of two competing padding classes
// and change the width of the skeleton while it shows.
it.each([
  { surface: "sidebar", containerWidth: 421, padding: "px-2" },
  { surface: "wide library", containerWidth: 1280, padding: "px-6" },
])(
  "sets the side padding of the $surface skeleton with one class",
  ({ containerWidth, padding }) => {
    const gridLayout = calculateSearchResultsGridLayout({ containerWidth });
    const markup = renderToStaticMarkup(
      <SearchResultsLoadingSkeleton
        isSingleColumnGrid={gridLayout.columnCount === 1}
        gridLayout={gridLayout}
        actualNumColumns={gridLayout.columnCount}
        resultsViewMode="grid"
        testId="skeleton"
      />,
    );
    const classNames = /class="([^"]*)"/.exec(markup)?.[1]?.split(" ") ?? [];

    expect(classNames.filter((name) => /^p[xlrse]?-/.test(name))).toEqual([
      padding,
    ]);
  },
);
