import type { Token } from "marked";
import { lazyMarkdownParser } from "@/features/core/live/ui/lazy-ui-modules";

const TOKEN_CACHE_LIMIT = 200;
const tokenCache = new Map<string, Token[]>();

/** The block tokens of a Markdown text, or null until `lazyMarkdownParser` is loaded. */
export const getMarkdownTokens = (text: string): Token[] | null => {
  const cachedTokens = tokenCache.get(text);
  if (cachedTokens != null) return cachedTokens;
  const parser = lazyMarkdownParser.getLoaded();
  if (parser == null) return null;

  const tokens = parser.marked.lexer(text, { gfm: true });
  tokenCache.set(text, tokens);
  if (tokenCache.size > TOKEN_CACHE_LIMIT) {
    const oldestText = tokenCache.keys().next().value;
    if (oldestText != null) tokenCache.delete(oldestText);
  }
  return tokens;
};
