export type SearchQueryDateFilter = { from?: string; to?: string };

export type DeterministicSearchDateFilterResult = {
  dateFilter: SearchQueryDateFilter;
  matchedText: string;
  cleanedQuery: string;
  strippedDatePhrase: boolean;
};

const EXACT_URL_OR_DOMAIN_PATTERN =
  /^(?:https?:\/\/[^\s]+|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?:\/[^\s]*)?)$/i;

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

const MAX_RELATIVE_UNIT_COUNT = {
  day: 3650,
  week: 520,
  month: 1200,
  year: 100,
} as const;

// Only unambiguous relative windows resolve here; calendar dates and years stay
// untouched so topical years (e.g. "films released in 2020") are never forced
// into save-date filters.
const DATE_CANDIDATE_PATTERN = new RegExp(
  [
    String.raw`(?<relative>(?:(?:from|in|over|during|within)\s+)?(?:the\s+)?(?<relMod>last|past|previous)\s+(?:(?<relCount>\d+|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+)?(?<relUnit>days?|weeks?|months?|years?))`,
    String.raw`(?<thisPeriod>(?:(?:from|in|during)\s+)?this\s+(?<thisUnit>week|month|year))`,
    String.raw`(?<dayWord>(?:from\s+)?(?<dayKind>today|yesterday))`,
  ].join("|"),
  "gi",
);

const FOLLOWING_OF_PATTERN = /^\s+of\b/i;

const DISQUALIFYING_PRECEDING_OPERATOR_PATTERN =
  /(?:(?:^|[\s([,])(?:before|after|since|until|till|through|thru|to|between|or|not|without|except|excluding)|[-–—])\s*$/iu;

const DISQUALIFYING_TRAILING_OPERATOR_PATTERN = /^\s+or\b/i;

const OTHER_CALENDAR_DATE_PATTERN =
  /\b(?:in|from|since|before|after|between)\s+\d{4}(?:-\d{2}(?:-\d{2})?)?\b/i;

const pad2 = (value: number): string => String(value).padStart(2, "0");

const formatUtcDate = (
  year: number,
  monthIndex: number,
  day: number,
): string => {
  const date = new Date(Date.UTC(year, monthIndex, day));
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
};

const addUtcDays = (isoDate: string, deltaDays: number): string => {
  const [year, month, day] = isoDate.split("-").map(Number);
  return formatUtcDate(year, month - 1, day + deltaDays);
};

const shiftUtcMonthsClamped = (
  year: number,
  monthIndex: number,
  day: number,
  deltaMonths: number,
): string => {
  const firstOfTarget = new Date(Date.UTC(year, monthIndex + deltaMonths, 1));
  const targetYear = firstOfTarget.getUTCFullYear();
  const targetMonth = firstOfTarget.getUTCMonth();
  const maxDay = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  return formatUtcDate(targetYear, targetMonth, Math.min(day, maxDay));
};

// Replace quoted text with non-whitespace sentinels of equal length so patterns
// never bridge across quoted phrases while preserving match offsets.
const maskQuotedText = (query: string): string =>
  query.replace(/"[^"]*"|“[^”]*”/gu, (match) => "\u0000".repeat(match.length));

const hasValidMatchBoundaries = (
  text: string,
  start: number,
  end: number,
): boolean => {
  const validLeft = start === 0 || /[\s([,]/.test(text[start - 1] ?? "");
  if (!validLeft) {
    return false;
  }
  if (end === text.length) {
    return true;
  }
  const nextChar = text[end] ?? "";
  if (/[\s)\],?!;:]/.test(nextChar)) {
    return true;
  }
  if (nextChar === ".") {
    const afterDot = text[end + 1] ?? "";
    return afterDot.length === 0 || !/[a-z0-9]/i.test(afterDot);
  }
  return false;
};

const cleanStrippedQuery = (
  original: string,
  start: number,
  end: number,
): { cleanedQuery: string; strippedDatePhrase: boolean } => {
  let before = original.slice(0, start);
  let after = original.slice(end);

  if (
    (before.trimEnd().endsWith("(") && after.trimStart().startsWith(")")) ||
    (before.trimEnd().endsWith("[") && after.trimStart().startsWith("]"))
  ) {
    before = before.trimEnd().slice(0, -1);
    after = after.trimStart().slice(1);
  }

  let combined = `${before} ${after}`.replace(/\s+/g, " ").trim();
  combined = combined.replace(/\s+([,?!;:.])/g, "$1");
  combined = combined
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  combined = combined.replace(/^[,;:]+(?:\s+|$)|^[-–—]+\s+/u, "").trim();
  combined = combined.replace(/\s+[-–—]+$|[,;:]+$/u, "").trim();

  if (!/[\p{L}\p{N}]/u.test(combined)) {
    return { cleanedQuery: original, strippedDatePhrase: false };
  }

  return { cleanedQuery: combined, strippedDatePhrase: true };
};

const normalizeRelativeUnit = (
  rawUnit: string,
): { unit: "day" | "week" | "month" | "year"; isPlural: boolean } => {
  const lower = rawUnit.toLowerCase();
  const isPlural = lower.endsWith("s");
  const singular = (isPlural ? lower.slice(0, -1) : lower) as
    "day" | "week" | "month" | "year";
  return { unit: singular, isPlural };
};

const resolveRelativeDateFilter = (params: {
  modifier: "last" | "past" | "previous";
  rawCount?: string;
  rawUnit: string;
  nowYear: number;
  nowMonth: number;
  nowDay: number;
  todayIso: string;
}): SearchQueryDateFilter | null => {
  const { unit, isPlural } = normalizeRelativeUnit(params.rawUnit);

  if (!params.rawCount) {
    // Reject plural without an explicit count (e.g. "last days of Rome").
    if (isPlural) {
      return null;
    }
    if (unit === "day") {
      const yesterdayIso = addUtcDays(params.todayIso, -1);
      return params.modifier === "previous"
        ? { from: yesterdayIso, to: yesterdayIso }
        : { from: yesterdayIso, to: params.todayIso };
    }
    if (unit === "week") {
      if (params.modifier === "past") {
        return { from: addUtcDays(params.todayIso, -7), to: params.todayIso };
      }
      // Match resolveSearchTimeFrame: start on last week's Monday and end today
      // so both calendar last week and the past seven days remain included.
      const dayOfWeek = new Date(
        Date.UTC(params.nowYear, params.nowMonth, params.nowDay),
      ).getUTCDay();
      const daysSinceMonday = (dayOfWeek + 6) % 7;
      return {
        from: addUtcDays(params.todayIso, -daysSinceMonday - 7),
        to: params.todayIso,
      };
    }
    if (unit === "month") {
      if (params.modifier === "past") {
        return {
          from: shiftUtcMonthsClamped(
            params.nowYear,
            params.nowMonth,
            params.nowDay,
            -1,
          ),
          to: params.todayIso,
        };
      }
      const prevFirst = new Date(
        Date.UTC(params.nowYear, params.nowMonth - 1, 1),
      );
      const prevYear = prevFirst.getUTCFullYear();
      const prevMonth = prevFirst.getUTCMonth();
      const prevMonthLastDay = new Date(
        Date.UTC(prevYear, prevMonth + 1, 0),
      ).getUTCDate();
      return {
        from: formatUtcDate(prevYear, prevMonth, 1),
        to: formatUtcDate(prevYear, prevMonth, prevMonthLastDay),
      };
    }
    if (params.modifier === "past") {
      return {
        from: shiftUtcMonthsClamped(
          params.nowYear,
          params.nowMonth,
          params.nowDay,
          -12,
        ),
        to: params.todayIso,
      };
    }
    const prevYear = params.nowYear - 1;
    return {
      from: `${prevYear}-01-01`,
      to: `${prevYear}-12-31`,
    };
  }

  const lowerCount = params.rawCount.toLowerCase();
  const count = NUMBER_WORDS[lowerCount] ?? Number.parseInt(lowerCount, 10);
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > MAX_RELATIVE_UNIT_COUNT[unit]
  ) {
    return null;
  }

  if (unit === "day") {
    return { from: addUtcDays(params.todayIso, -count), to: params.todayIso };
  }
  if (unit === "week") {
    return {
      from: addUtcDays(params.todayIso, -count * 7),
      to: params.todayIso,
    };
  }
  if (unit === "month") {
    return {
      from: shiftUtcMonthsClamped(
        params.nowYear,
        params.nowMonth,
        params.nowDay,
        -count,
      ),
      to: params.todayIso,
    };
  }
  return {
    from: shiftUtcMonthsClamped(
      params.nowYear,
      params.nowMonth,
      params.nowDay,
      -count * 12,
    ),
    to: params.todayIso,
  };
};

// Route short retrieval-date queries through the planner too.
// Ignore dates inside straight or curly double quotes.
export function hasSearchQueryTimeFrame(query: string): boolean {
  const unquoted = maskQuotedText(query);
  return /\b(?:(?:last|past|previous)\s+(?:(?:\d+|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+)?(?:days?|weeks?|months?|years?)|this\s+(?:week|month|year)|today|yesterday|(?:since|before|after|between)\s+\d{4}(?:-\d{2}(?:-\d{2})?)?)\b/i.test(
    unquoted,
  );
}

/**
 * Deterministically resolves common unambiguous relative retrieval time frames
 * into inclusive UTC calendar date bounds and strips the date phrase when
 * meaningful search text remains. Returns `null` when no relative date phrase
 * is present or when surrounding operators or qualifiers make the expression
 * ambiguous, so callers fall back to the LLM rewrite.
 */
export function extractDeterministicSearchDateFilter(
  query: string,
  now: Date = new Date(),
): DeterministicSearchDateFilterResult | null {
  const trimmed = query.trim();
  if (!trimmed || EXACT_URL_OR_DOMAIN_PATTERN.test(trimmed)) {
    return null;
  }

  const nowYear = now.getUTCFullYear();
  const nowMonth = now.getUTCMonth();
  const nowDay = now.getUTCDate();
  const todayIso = formatUtcDate(nowYear, nowMonth, nowDay);
  const masked = maskQuotedText(trimmed);

  const resolvedCandidates: Array<{
    start: number;
    end: number;
    dateFilter: SearchQueryDateFilter;
  }> = [];
  let hasUnresolvableCandidate = false;

  for (const match of masked.matchAll(DATE_CANDIDATE_PATTERN)) {
    const start = match.index;
    const matchedText = match[0];
    const end = start + matchedText.length;
    if (!hasValidMatchBoundaries(masked, start, end)) {
      continue;
    }

    // Surrounding operators (e.g. "before yesterday", "in 2024 or last week")
    // change the intended range and must reach the rewrite model intact.
    const trailing = masked.slice(end);
    if (
      DISQUALIFYING_PRECEDING_OPERATOR_PATTERN.test(masked.slice(0, start)) ||
      DISQUALIFYING_TRAILING_OPERATOR_PATTERN.test(trailing)
    ) {
      hasUnresolvableCandidate = true;
      continue;
    }

    const groups = match.groups ?? {};
    let dateFilter: SearchQueryDateFilter | null = null;

    if (groups.dayWord && groups.dayKind) {
      const kind = groups.dayKind.toLowerCase();
      const targetIso = kind === "today" ? todayIso : addUtcDays(todayIso, -1);
      dateFilter = { from: targetIso, to: targetIso };
    } else if (groups.thisPeriod && groups.thisUnit) {
      const unit = groups.thisUnit.toLowerCase();
      if (unit === "week") {
        const dayOfWeek = new Date(
          Date.UTC(nowYear, nowMonth, nowDay),
        ).getUTCDay();
        const daysSinceMonday = (dayOfWeek + 6) % 7;
        dateFilter = {
          from: addUtcDays(todayIso, -daysSinceMonday),
          to: todayIso,
        };
      } else if (unit === "month") {
        dateFilter = {
          from: formatUtcDate(nowYear, nowMonth, 1),
          to: todayIso,
        };
      } else {
        dateFilter = { from: `${nowYear}-01-01`, to: todayIso };
      }
    } else if (groups.relative && groups.relMod && groups.relUnit) {
      // Phrases like "the last week of 2024" or "last 2 weeks of 2024" are not
      // rolling windows relative to today.
      if (FOLLOWING_OF_PATTERN.test(trailing)) {
        hasUnresolvableCandidate = true;
      } else {
        dateFilter = resolveRelativeDateFilter({
          modifier: groups.relMod.toLowerCase() as "last" | "past" | "previous",
          rawCount: groups.relCount,
          rawUnit: groups.relUnit,
          nowYear,
          nowMonth,
          nowDay,
          todayIso,
        });
      }
    }

    if (!dateFilter) {
      hasUnresolvableCandidate = true;
      continue;
    }
    resolvedCandidates.push({ start, end, dateFilter });
  }

  if (hasUnresolvableCandidate || resolvedCandidates.length !== 1) {
    return null;
  }

  const [candidate] = resolvedCandidates;
  const { cleanedQuery, strippedDatePhrase } = cleanStrippedQuery(
    trimmed,
    candidate.start,
    candidate.end,
  );
  if (
    strippedDatePhrase &&
    (hasSearchQueryTimeFrame(cleanedQuery) ||
      OTHER_CALENDAR_DATE_PATTERN.test(maskQuotedText(cleanedQuery)))
  ) {
    return null;
  }

  return {
    dateFilter: candidate.dateFilter,
    matchedText: trimmed.slice(candidate.start, candidate.end),
    cleanedQuery,
    strippedDatePhrase,
  };
}

export function parseSearchDateFilter(value: unknown): SearchQueryDateFilter {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Search date filter must be an object");
  }
  const input = value as Record<string, unknown>;
  const parseDate = (date: unknown): string | undefined => {
    if (date == null) {
      return undefined;
    }
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error("Search date bounds must use YYYY-MM-DD");
    }
    const timestamp = Date.parse(`${date}T00:00:00.000Z`);
    if (
      !Number.isFinite(timestamp) ||
      new Date(timestamp).toISOString().slice(0, 10) !== date
    ) {
      throw new Error("Search date bound is not a valid calendar date");
    }
    return date;
  };
  const from = parseDate(input.from);
  const to = parseDate(input.to);
  if ((!from && !to) || (from && to && from > to)) {
    throw new Error("Search date filter must contain an ordered date range");
  }
  return { from, to };
}

export function intersectSearchDateFilter(
  timeRange: { start?: number; end?: number },
  dateFilter: SearchQueryDateFilter | undefined,
): { start?: number; end?: number } {
  if (!dateFilter) {
    return timeRange;
  }
  const filter = parseSearchDateFilter(dateFilter);
  const starts = [
    timeRange.start,
    filter.from ? Date.parse(`${filter.from}T00:00:00.000Z`) : undefined,
  ].filter((value): value is number => value != null);
  const ends = [
    timeRange.end,
    filter.to ? Date.parse(`${filter.to}T23:59:59.999Z`) : undefined,
  ].filter((value): value is number => value != null);
  // A disjoint intersection stays empty; never widen an explicit UI filter.
  return {
    start: starts.length ? Math.max(...starts) : undefined,
    end: ends.length ? Math.min(...ends) : undefined,
  };
}
