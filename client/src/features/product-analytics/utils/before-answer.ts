import type { MeasuredServer } from "@app/common/features/product-analytics/types";
import { Effect } from "effect";
import type { BeforeAnswer } from "../logic/types";
import type { VisitorCountryServiceInterface } from "../services/types";

/**
 * Where the law asks for a yes before a browser may keep an ID for statistics:
 * the European Economic Area with its overseas regions, the United Kingdom with
 * its islands and Gibraltar, and Switzerland.
 */
const COUNTRIES_THAT_ASK_FIRST = new Set(
  (
    "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK " +
    "AX GF GP MF MQ RE YT " +
    "GB GG GI IM JE " +
    "CH"
  ).split(" "),
);

type MeasuredPage = {
  navigator: { globalPrivacyControl?: boolean };
  ReactNativeWebView?: unknown;
};

/** Global Privacy Control, which some browsers send for the person. */
export const refusesAllTracking = (page: object): boolean =>
  (page as MeasuredPage).navigator.globalPrivacyControl === true;

/** An unknown country counts as one that asks first. */
export function readBeforeAnswer({
  server,
  page,
  country,
}: {
  server: MeasuredServer;
  /** Null in the service worker of the extension. */
  page: object | null;
  country: VisitorCountryServiceInterface;
}): Effect.Effect<BeforeAnswer> {
  if (server === "self-hosted" || !page) return Effect.succeed("nothing");
  // Apple asks for a yes in apps, also for a count without an ID.
  if ((page as MeasuredPage).ReactNativeWebView)
    return Effect.succeed("nothing");
  if (refusesAllTracking(page)) return Effect.succeed("counted");
  return country
    .read()
    .pipe(
      Effect.map((code) =>
        code === null || COUNTRIES_THAT_ASK_FIRST.has(code)
          ? "counted"
          : "connected",
      ),
    );
}
