import {
  parseSearchDateFilter,
  type SearchQueryDateFilter,
} from "@app/common/features/core/utils/search/search-query-date-filter";

// Models add words such as "yesterday evening" or "in the past 2 weeks".
const RELATIVE_TIME_FRAME =
  /\b(?:(today|yesterday)|(this|last) (week|month|year)|(\d{1,3}) (day|week|month|year)s?)\b/;

const toDate = (value: Date): string => value.toISOString().slice(0, 10);

/**
 * Turns the period that the rewrite model names into dates. Fast models name a
 * period reliably but make calendar mistakes, and a wrong date filter hides
 * the item that the user looks for. An unknown period therefore sets no filter.
 */
export function resolveSearchTimeFrame(
  timeFrame: unknown,
  currentDateUTC: string,
): SearchQueryDateFilter | undefined {
  if (typeof timeFrame !== "string") {
    return parseSearchDateFilter(timeFrame);
  }
  const match = RELATIVE_TIME_FRAME.exec(timeFrame.toLowerCase());
  if (!match) {
    return undefined;
  }
  const [, day, position, unit, count, countedUnit] = match;
  const today = new Date(`${currentDateUTC}T00:00:00.000Z`);
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const date = today.getUTCDate();
  const range = (from: number, to: number = today.getTime()) => ({
    from: toDate(new Date(from)),
    to: toDate(new Date(to)),
  });

  if (day) {
    const only = Date.UTC(year, month, date - (day === "yesterday" ? 1 : 0));
    return range(only, only);
  }
  if (unit === "week") {
    // "Last week" can mean the calendar week or the past seven days. Start on
    // its Monday and end today, so that the filter keeps both.
    const daysSinceMonday = (today.getUTCDay() + 6) % 7;
    return range(
      Date.UTC(
        year,
        month,
        date - daysSinceMonday - (position === "last" ? 7 : 0),
      ),
    );
  }
  if (unit === "month") {
    return position === "last"
      ? range(Date.UTC(year, month - 1, 1), Date.UTC(year, month, 0))
      : range(Date.UTC(year, month, 1));
  }
  if (unit === "year") {
    return position === "last"
      ? range(Date.UTC(year - 1, 0, 1), Date.UTC(year - 1, 11, 31))
      : range(Date.UTC(year, 0, 1));
  }

  const amount = Number(count);
  if (countedUnit === "day" || countedUnit === "week") {
    return range(
      Date.UTC(year, month, date - amount * (countedUnit === "week" ? 7 : 1)),
    );
  }
  const firstMonth = month - amount * (countedUnit === "year" ? 12 : 1);
  const lastDayOfFirstMonth = new Date(
    Date.UTC(year, firstMonth + 1, 0),
  ).getUTCDate();
  return range(Date.UTC(year, firstMonth, Math.min(date, lastDayOfFirstMonth)));
}
