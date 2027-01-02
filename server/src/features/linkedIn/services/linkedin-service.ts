import { Effect } from "effect";
import type { SafeOutboundRequestServiceInterface } from "../../core/services/types";
import type { DirectLinkedInServiceInterface } from "../types";
import { fetchPublicPostHtml } from "../utils/fetch-public-post";

export class LinkedInService implements DirectLinkedInServiceInterface {
  constructor(
    private readonly deps: { outbound: SafeOutboundRequestServiceInterface },
  ) {}

  fetchPublicPostHtmlEffect(url: string): Effect.Effect<string, unknown> {
    return fetchPublicPostHtml(this.deps.outbound, url);
  }
}
