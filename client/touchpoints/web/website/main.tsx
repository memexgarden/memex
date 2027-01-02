import { getWebsiteClientRouteEntry } from "@/features/app-entry-points/utils/website-route-entry";
import { showStartupError } from "../show-startup-error";

const routeEntry =
  typeof window === "undefined"
    ? null
    : getWebsiteClientRouteEntry(window.location.pathname);

switch (routeEntry) {
  case "app":
    void import("../app-main").catch(showStartupError);
    break;
  case "comparison":
    void import("./comparison-main").catch(showStartupError);
    break;
  case "marketing":
    void import("./marketing-main").catch(showStartupError);
    break;
}
