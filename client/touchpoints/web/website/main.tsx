import { getWebsiteClientRouteEntry } from "@/features/app-entry-points/utils/website-route-entry";

const routeEntry =
  typeof window === "undefined"
    ? null
    : getWebsiteClientRouteEntry(window.location.pathname);

switch (routeEntry) {
  case "app":
    void import("../app-main");
    break;
  case "comparison":
    void import("./comparison-main");
    break;
  case "marketing":
    void import("./marketing-main");
    break;
}
