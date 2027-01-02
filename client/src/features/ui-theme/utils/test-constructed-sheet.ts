import { parseTopLevelCssItems } from "../../../../build-config/plugins/tailwind-responsive-layers";

/** happy-dom does not parse `@layer`, so the tests read blocks with this. */
class TestRule {
  readonly cssRules: TestRule[] = [];

  constructor(
    readonly header: string,
    readonly text: string,
    children: TestRule[] = [],
  ) {
    this.cssRules.push(...children);
  }

  insertRule(css: string, index = 0): number {
    const rules = parseRules(css);
    if (rules.length !== 1) {
      throw new DOMException("Cannot parse the rule", "SyntaxError");
    }
    this.cssRules.splice(index, 0, rules[0]);
    return index;
  }

  deleteRule(index: number): void {
    this.cssRules.splice(index, 1);
  }
}

function parseRules(css: string): TestRule[] {
  return (
    parseTopLevelCssItems(css)
      // A browser leaves out a rule with a selector that it does not know.
      .filter(({ header }) => !header.includes(":unknown"))
      .map(({ header, body, raw }) =>
        header.startsWith("@layer")
          ? new TestRule(header, raw, parseRules(body))
          : new TestRule(header, raw),
      )
  );
}

export class TestConstructedSheet extends TestRule {
  /** How often the browser parsed the whole sheet. */
  replaceCount = 0;

  constructor() {
    super("", "");
  }

  replaceSync(css: string): void {
    this.replaceCount += 1;
    this.cssRules.splice(0, this.cssRules.length, ...parseRules(css));
  }

  /** The rules of a layer, in the order of the cascade. */
  readLayer(name: string): string[] {
    return this.cssRules
      .filter(({ header }) => header === `@layer ${name}`)
      .flatMap(({ cssRules }) => cssRules.map(({ text }) => text));
  }
}
