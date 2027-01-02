import {
  lazyContentTypeBodies,
  lazyMarkdownParser,
  lazyMemexStaticContent,
  type LazyUIModule,
} from "@/features/core/live/ui/lazy-ui-modules";
import { mayHoldMarkdownTable } from "@/features/core/utils/markdown-table-hint";

type ResultContent = { type: string; quote?: unknown };

/**
 * The renderers that the cards of these results need for their first frame. A
 * list holds its cards until they are loaded, so no card changes height later.
 */
export function getResultContentModules(
  results: Iterable<ResultContent>,
): LazyUIModule<unknown>[] {
  const modules = new Set<LazyUIModule<unknown>>();
  for (const { type, quote } of results) {
    if (type === "annotation" || type === "selector") {
      modules.add(lazyMemexStaticContent);
    } else {
      modules.add(lazyContentTypeBodies);
    }
    if (
      type === "twitter" ||
      type === "reddit" ||
      mayHoldMarkdownTable(quote)
    ) {
      modules.add(lazyMarkdownParser);
    }
  }
  return [...modules];
}
