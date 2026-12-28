import { Effect } from "effect";
import type { MemexSocialOperation } from "@app/common/features/self-hosting/types";
import { isHostOnDomain } from "@app/common/features/core/utils/url-utils/url-host";
import type { SafeOutboundRequestServiceInterface } from "../../core/services/types";
import { attemptSync } from "../../core/utils/attempt";
import { SocialContentProviderError } from "./provider-config";
import { asRecord } from "./payload-helpers";

type PageReaders = {
  outbound: Pick<SafeOutboundRequestServiceInterface, "fetchTextEffect">;
  readLinkedInPage: (url: string) => Effect.Effect<string, unknown>;
  extractMetaContent: (html: string, names: string[]) => string | null;
  extractLinkedInPostSaveDataFromHtml: (params: {
    url: string;
    html: string;
  }) => unknown;
  parseCompany: (html: string) => Record<string, unknown> | undefined;
};

function invalid(operation: MemexSocialOperation) {
  return new SocialContentProviderError({
    code: "invalid_response",
    message: `Invalid public page for ${operation}`,
  });
}

export function acquirePublicContent(
  operation: MemexSocialOperation,
  input: Record<string, string>,
  readers: PageReaders,
) {
  return Effect.gen(function* () {
    if (operation === "substack-publication-search") {
      const url = new URL("https://substack.com/api/v1/publication/search");
      url.search = new URLSearchParams({
        query: input.query,
        skipExplanation: "false",
        sort: "relevance",
        page: input.page ?? "0",
        limit: input.limit ?? "25",
      }).toString();
      const page = yield* readers.outbound.fetchTextEffect(url, {
        headers: {
          Accept: "application/json",
          Origin: url.origin,
          Referer: url.origin + "/discover",
        },
        maxResponseBytes: 5 * 1024 * 1024,
      });
      const result = yield* Effect.try({
        try: () => asRecord(JSON.parse(page.body)),
        catch: () => invalid(operation),
      });
      if (page.status !== 200 || !Array.isArray(result?.results))
        return yield* Effect.fail(invalid(operation));
      return { results: result.results, substack: result };
    }
    const url = yield* attemptSync(() => new URL(input.url));
    const rumble = operation === "rumble-channel";
    if (
      !isHostOnDomain(url.hostname, rumble ? "rumble.com" : "linkedin.com") ||
      !["http:", "https:"].includes(url.protocol) ||
      url.port ||
      url.username ||
      url.password
    )
      return yield* Effect.fail(invalid(operation));
    if (rumble) {
      const path = url.pathname.split("/").slice(1, 3).join("/");
      if (!/^(c|user)\/[\w.-]+$/.test(path))
        return yield* Effect.fail(invalid(operation));
      const channel = "https://rumble.com/" + path;
      const page = yield* readers.outbound.fetchTextEffect(channel, {
        maxResponseBytes: 5 * 1024 * 1024,
      });
      const title = readers.extractMetaContent(page.body, ["og:title"]);
      if (page.status !== 200 || !title)
        return yield* Effect.fail(invalid(operation));
      const avatar = readers.extractMetaContent(page.body, ["og:image"]);
      return {
        profile: {
          handle: path,
          profile_url: channel,
          display_name: title,
          avatar: avatar ? { url: avatar } : undefined,
          bio: readers.extractMetaContent(page.body, [
            "og:description",
            "description",
          ]),
        },
      };
    }
    const html = yield* readers.readLinkedInPage(url.href);
    if (operation === "linkedin-profile") return { html };
    if (operation === "linkedin-post")
      return yield* attemptSync(() =>
        readers.extractLinkedInPostSaveDataFromHtml({ url: url.href, html }),
      );
    const company = yield* attemptSync(() => readers.parseCompany(html));
    if (!company?.name) return yield* Effect.fail(invalid(operation));
    return { company };
  });
}
