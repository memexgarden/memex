import { parseUrlWithDefaultHttps } from "@app/common/features/core/utils/url-utils/url-host";

type Input = Record<string, unknown>;

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().replace(/\s+/g, " ");
  return normalized.length > 120
    ? normalized.slice(0, 119) + "…"
    : normalized || undefined;
}

function queries(input: Input) {
  const values = Array.isArray(input.queries) ? input.queries : [input.query];
  return values
    .slice(0, 6)
    .flatMap((value) => {
      const query = text(
        value && typeof value === "object" && "query" in value
          ? value.query
          : value,
      );
      return query ? [`“${query}”`] : [];
    })
    .join(", ");
}

export function researchActivity(name: string | undefined, input: Input = {}) {
  const tool = name?.toLowerCase();
  const url = text(input.url);
  const domain = url
    ? parseUrlWithDefaultHttps(url)?.hostname.replace(/^www\./, "")
    : undefined;
  switch (tool) {
    case "library.search":
    case "library.multi_search":
    case "library.search_pdf":
    case "content.search":
    case "websearch":
    case "web_search":
    case "x_search":
    case "x_keyword_search":
    case "x_semantic_search": {
      const query = queries(input);
      const target = tool.startsWith("x_")
        ? "X"
        : tool.startsWith("web")
          ? "the web"
          : tool === "library.search_pdf"
            ? "PDFs"
            : "your library";
      const host = text(input.domain) ?? domain;
      if (host && tool === "websearch")
        return {
          title: "Reading",
          completedTitle: "Read",
          metadata: host,
          sources: [{ label: host, host }],
        };
      const scope = query ? `${target} for` : target;
      return {
        title: `Searching ${scope}`,
        completedTitle: `Searched ${scope}`,
        metadata: query || text(input.tagName),
      };
    }
    case "webfetch":
    case "web_fetch":
    case "browse_page":
    case "library.get_saved_content_by_url":
    case "library.get_html":
    case "library.get_pdf_document":
    case "library.get_transcript":
    case "library.inspect_contents":
    case "library.get_entities": {
      const count = Array.isArray(input.contentIds)
        ? input.contentIds.length
        : 0;
      const title =
        tool === "library.get_transcript"
          ? "Reading transcript"
          : tool === "library.get_pdf_document"
            ? "Reading PDF"
            : count > 1
              ? `Reading ${count} sources`
              : "Reading";
      const metadata = [text(input.title), domain].filter(Boolean).join(" · ");
      return {
        title: !metadata && title === "Reading" ? "Reading source" : title,
        metadata,
        sources: metadata ? [{ label: metadata, host: domain }] : undefined,
      };
    }
    default:
      return undefined;
  }
}
