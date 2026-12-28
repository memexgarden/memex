/** Tells if a style sheet of Memex uses a class name. */
export type IsStyleClass = (name: string) => boolean;

const CLASS_IN_SELECTOR =
  /\.((?:\\[\da-f]{1,6}\s?|\\.|[\w-]|[^\p{ASCII}])+)/giu;

function* readClasses(rules: CSSRuleList): Generator<string> {
  for (const rule of rules) {
    if ("selectorText" in rule)
      for (const [, name] of String(rule.selectorText).matchAll(
        CLASS_IN_SELECTOR,
      ))
        yield name;
    // Layers, media queries and nested rules.
    if ("cssRules" in rule) yield* readClasses(rule.cssRules as CSSRuleList);
  }
}

function getRules(sheet: CSSStyleSheet): CSSRuleList | null {
  try {
    return sheet.cssRules;
  } catch {
    // The browser hides the rules of a sheet from another site.
    return null;
  }
}

/**
 * A class name can come from a person: the language of a code block, or a
 * link that was pasted from another page. The replay of a recording needs only
 * the names that a style sheet uses.
 */
export function createStyleClassCheck(page: Document): IsStyleClass {
  let sheetCount = -1;
  let known = new Set<string>();
  return (name) => {
    const sheets = [...page.styleSheets, ...page.adoptedStyleSheets];
    if (sheets.length !== sheetCount) {
      sheetCount = sheets.length;
      known = new Set(
        sheets.flatMap((sheet) => {
          const rules = getRules(sheet);
          return rules ? [...readClasses(rules)] : [];
        }),
      );
    }
    return known.has(CSS.escape(name));
  };
}
