import { randomUUID } from "node:crypto";
import { recordedPage } from "../page-recordings.ts";
import {
  gatewayJson,
  namespaceEnvironment,
  signInExtensionTestAccountToken,
} from "./fixture-gateway.ts";
import {
  savePageWithBrowserCopyAsAccount,
  type ExtensionTestUser,
} from "./fixtures.ts";
import type { ExtensionNamespace } from "./namespace.ts";

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi,
    (
      match,
      dec: string | undefined,
      hex: string | undefined,
      name?: string,
    ) => {
      if (dec) return String.fromCodePoint(Number.parseInt(dec, 10));
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
      return (name && NAMED_HTML_ENTITIES[name.toLowerCase()]) ?? match;
    },
  );
}

/** Match ExtensionHostPageObject.firstParagraph without navigating to the page. */
export function recordedFirstParagraph(url: string): string {
  const { status, headers, body } = recordedPage(url);
  if (status !== 200 || !headers["content-type"]?.startsWith("text/html")) {
    throw new Error(`Expected a recorded HTML page for ${url}`);
  }
  const html = body.toString("utf8");
  const mainMatch = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  const paragraphMatch =
    mainMatch && /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(mainMatch[1]!);
  const quote = paragraphMatch
    ? decodeHtmlEntities(paragraphMatch[1]!.replace(/<[^>]+>/g, ""))
    : "";
  if (!quote.trim())
    throw new Error(`No recorded article paragraph for ${url}`);
  return quote;
}

/**
 * Highlights `quote` (words the page shows) in the default colour on
 * the web page at `url` for `user`, through the real application APIs: the
 * page is saved with the HTML the extension sends, then the highlight
 * annotation and its text selector are saved on that page, as the extension
 * saves a highlight on a page that is already saved. Prerequisite only; the
 * extension paints the highlight on the next visit to the page.
 */
export async function highlightTextOnPageAsAccount(
  namespace: ExtensionNamespace,
  user: ExtensionTestUser,
  params: { url: string; quote: string },
): Promise<{ annotationId: string; selectorId: string }> {
  const pageId = await savePageWithBrowserCopyAsAccount(namespace, user, {
    url: params.url,
  });
  const env = await namespaceEnvironment(namespace);
  const accessToken = await signInExtensionTestAccountToken(
    namespace,
    env,
    user,
  );
  const headers = {
    "x-memex-key": env.MEMEX_PUBLISHABLE_KEY,
    authorization: `Bearer ${accessToken}`,
    "content-type": "application/json",
  };
  // The selector names the page by its external id, which the backend
  // derived from the URL when it saved the page.
  const [page] = await gatewayJson<Array<{ external_id: string | null }>>(
    namespace,
    `/api/v1/rest/content_entities?id=eq.${pageId}&select=external_id`,
    { method: "GET", headers, operation: "Read the saved page" },
  );
  if (!page?.external_id) {
    throw new Error(`The saved page ${pageId} has no external id`);
  }
  const annotationId = randomUUID();
  const selectorId = randomUUID();
  await gatewayJson(namespace, "/api/v1/functions/save-content-entity", {
    method: "POST",
    headers,
    body: JSON.stringify({
      data: {
        id: annotationId,
        type: "annotation",
        content: {
          type: "doc",
          content: [
            {
              type: "memex-reference",
              attrs: { contentId: selectorId },
            },
          ],
        },
        tag_ids: [],
      },
      relatedContentIds: [selectorId, pageId],
      unsavedReferences: [
        {
          clientReferenceId: selectorId,
          entity: {
            id: selectorId,
            type: "selector",
            selector_type: "text_selector",
            target_id: pageId,
            external_id: page.external_id,
            quote: params.quote,
            color: 1,
          },
        },
      ],
    }),
    operation: "Save highlight annotation",
  });
  return { annotationId, selectorId };
}
