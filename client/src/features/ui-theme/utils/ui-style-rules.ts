import type { UiChunkRules } from "./chunk-sheets";

const NO_LAYER = "";
const PROPERTIES_LAYER = "properties";

/** The CSS of the rules by layer, then by their place in the build. */
type RulesByLayer = Map<string, Map<number, string>>;

function collectRules(chunk: UiChunkRules, into: RulesByLayer): void {
  for (const [layer, lines] of Object.entries(chunk.layers)) {
    let rules = into.get(layer);
    if (rules == null) {
      rules = new Map();
      into.set(layer, rules);
    }
    for (const line of lines.split("\n")) {
      const end = line.indexOf(" ");
      rules.set(Number(line.slice(0, end)), line.slice(end + 1));
    }
  }
}

function collectProperties(chunk: UiChunkRules, into: Set<string>): void {
  for (const declaration of chunk.properties.split("\n")) {
    if (declaration !== "") {
      into.add(declaration);
    }
  }
}

/** One rule for all properties, because it matches every element. */
const toPropertiesRule = (properties: Set<string>) =>
  `*, ::before, ::after, ::backdrop { ${[...properties].join(" ")} }`;

const sortByPlace = (rules: Map<number, string>) =>
  [...rules].sort(([a], [b]) => a - b);

function toStyleText(layer: string, rules: Map<number, string>): string {
  const css = sortByPlace(rules)
    .map(([, rule]) => rule)
    .join("");
  return layer === NO_LAYER ? css : `@layer ${layer}{${css}}`;
}

/** The rules of one build as text, for roots that cannot share a sheet. */
export class StyleTextRules {
  private readonly rules: RulesByLayer = new Map();
  private readonly properties = new Set<string>();
  text = "";

  add(chunks: UiChunkRules[]): void {
    for (const chunk of chunks) {
      collectRules(chunk, this.rules);
      collectProperties(chunk, this.properties);
    }
    const layers = [...this.rules].map(([layer, rules]) =>
      toStyleText(layer, rules),
    );
    this.text = `@layer ${PROPERTIES_LAYER}{${toPropertiesRule(this.properties)}}${layers.join("")}`;
  }
}

/** The first position whose place is not below the given one. */
function findPosition(places: number[], place: number): number {
  let low = 0;
  let high = places.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (places[middle] < place) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/**
 * The rules of one build in one constructed sheet, which all shadow roots of
 * the page adopt. The browser parses a rule once, and only its place stays in
 * the memory of the page.
 */
export class SharedSheetRules {
  readonly sheet = new CSSStyleSheet();
  private readonly properties = new Set<string>();
  /** The layer blocks at the start of the sheet, in their order. */
  private readonly layers: string[] = [];
  /** The places of the rules that each layer has, in rising order. */
  private readonly places = new Map<string, number[]>();

  add(chunks: UiChunkRules[]): void {
    const rules: RulesByLayer = new Map();
    const propertyCount = this.properties.size;
    for (const chunk of chunks) {
      collectRules(chunk, rules);
      collectProperties(chunk, this.properties);
    }
    if (this.layers.length === 0 && this.parseFirstRules(rules)) {
      return;
    }
    if (this.properties.size > propertyCount) {
      const block = this.openLayer(PROPERTIES_LAYER);
      if (block.cssRules.length > 0) {
        block.deleteRule(0);
      }
      block.insertRule(toPropertiesRule(this.properties), 0);
    }
    for (const [layer, layerRules] of rules) {
      this.insert(layer, layerRules);
    }
  }

  /** Parses the first rules in one step. False when the browser left one out. */
  private parseFirstRules(rules: RulesByLayer): boolean {
    const layers = [...rules.keys()].filter((layer) => layer !== NO_LAYER);
    const loose = rules.get(NO_LAYER) ?? new Map<number, string>();
    this.sheet.replaceSync(
      [
        `@layer ${PROPERTIES_LAYER}{${toPropertiesRule(this.properties)}}`,
        ...layers.map((layer) => toStyleText(layer, rules.get(layer)!)),
        toStyleText(NO_LAYER, loose),
      ].join(""),
    );
    this.layers.push(PROPERTIES_LAYER, ...layers);
    const isWhole =
      this.sheet.cssRules.length === this.layers.length + loose.size &&
      layers.every(
        (layer) =>
          this.openLayer(layer).cssRules.length === rules.get(layer)!.size,
      );
    if (!isWhole) {
      // The positions in the sheet would no longer be those of the places.
      this.sheet.replaceSync(
        `@layer ${PROPERTIES_LAYER}{${toPropertiesRule(this.properties)}}`,
      );
      this.layers.length = 1;
      return false;
    }
    for (const [layer, layerRules] of rules) {
      this.places.set(
        layer,
        sortByPlace(layerRules).map(([place]) => place),
      );
    }
    return true;
  }

  private openLayer(layer: string): CSSGroupingRule {
    let index = this.layers.indexOf(layer);
    if (index === -1) {
      index = this.layers.length;
      this.sheet.insertRule(`@layer ${layer}{}`, index);
      this.layers.push(layer);
    }
    return this.sheet.cssRules[index] as CSSGroupingRule;
  }

  private insert(layer: string, rules: Map<number, string>): void {
    const isLoose = layer === NO_LAYER;
    const parent = isLoose ? this.sheet : this.openLayer(layer);
    const start = isLoose ? this.layers.length : 0;
    let places = this.places.get(layer);
    if (places == null) {
      places = [];
      this.places.set(layer, places);
    }
    for (const [place, css] of sortByPlace(rules)) {
      const position = findPosition(places, place);
      if (places[position] === place) {
        continue;
      }
      try {
        parent.insertRule(css, start + position);
      } catch (error) {
        // A stylesheet leaves out a rule that the browser does not know.
        if (error instanceof DOMException && error.name === "SyntaxError") {
          continue;
        }
        throw error;
      }
      places.splice(position, 0, place);
    }
  }
}
