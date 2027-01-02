import { getMemexBaseUrl } from "@/features/core/utils/memex-url-utils";
import type {
  SiteButtons,
  SiteButtonsHost,
  StandingSiteButtons,
} from "./types";

/**
 * Lets the Logic of a site answer its buttons. It takes over those that stand
 * on the page already, or adds them. Returns the function that takes them away.
 */
export function connectSiteButtons<Request extends object>(
  buttons: SiteButtons<Request>,
  {
    document,
    host,
    standing,
  }: {
    document: Document;
    host: SiteButtonsHost<Request>;
    /** `siteButtons` of the services. A runtime without a standby has none. */
    standing: StandingSiteButtons | undefined;
  },
): () => void {
  const removeStanding = standing?.connect(buttons, host);
  if (removeStanding) return removeStanding;
  const removal = new AbortController();
  buttons.mount({
    document,
    host,
    memexOrigin: getMemexBaseUrl(),
    signal: removal.signal,
  });
  return () => removal.abort();
}
