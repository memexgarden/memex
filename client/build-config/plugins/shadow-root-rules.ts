import { optimize } from "@tailwindcss/node";
import { createHash } from "crypto";
import type { UiChunkRules } from "../../src/features/ui-theme/utils/chunk-sheets";
import { toShadowRootStyles } from "./shadow-root-styles";
import {
  type CssItem,
  parseTopLevelCssItems,
} from "./tailwind-responsive-layers";
import { isLayerOrderStatement } from "./utility-sheets";

const LAYER_HEADER = /^@layer\s+([\w-]+)$/;
const CONDITION_HEADER = /^@(?:media|container|supports|starting-style)\b/;
const PROPERTY_HEADER = /^@property\b/;
/** The name for rules outside all layers, such as `@keyframes`. */
const NO_LAYER = "";

interface SourceRule {
  layer: string;
  /** The same for this rule in every sheet of the build. */
  key: string;
  css: string;
}

type RulePart = Omit<SourceRule, "layer">;

/** The theme tokens are one block, which has other tokens in each sheet. */
function splitThemeBlock(item: CssItem): RulePart[] {
  const declarations = parseTopLevelCssItems(item.body);
  const parts = declarations.every(({ kind }) => kind === "statement")
    ? declarations.map(({ raw }) => `${item.header} { ${raw} }`)
    : [item.raw];
  return parts.map((css) => ({ key: css, css }));
}

/**
 * Tailwind puts neighbours with one condition in one block, and neighbours
 * with one selector in one rule. Which rules are neighbours depends on the
 * other rules of the sheet, so the conditions and the selector name a rule.
 */
function splitUtility(item: CssItem): RulePart[] {
  return CONDITION_HEADER.test(item.header)
    ? parseTopLevelCssItems(item.body)
        .flatMap(splitUtility)
        .map(({ key, css }) => ({
          key: `${item.header}{${key}`,
          css: `${item.header} { ${css} }`,
        }))
    : [{ key: item.header, css: item.raw }];
}

/** Splits a compiled sheet into what Tailwind made for each class name. */
function splitSheet(sheet: string) {
  const rules: SourceRule[] = [];
  const properties: string[] = [];
  const addRules = (layer: string, parts: RulePart[]) =>
    rules.push(
      ...parts.map(({ key, css }) => ({ layer, key: `${layer}{${key}`, css })),
    );
  for (const item of parseTopLevelCssItems(sheet)) {
    const layer = LAYER_HEADER.exec(item.header)?.[1];
    if (isLayerOrderStatement(item)) {
      continue;
    }
    if (PROPERTY_HEADER.test(item.header)) {
      properties.push(...toShadowRootStyles(item.raw).propertyDeclarations);
    } else if (layer == null) {
      addRules(NO_LAYER, [{ key: item.header, css: item.raw }]);
      // Tailwind's `properties` layer gives the same values as `@property`, for
      // browsers without it. Shadow roots always get these values.
    } else if (layer !== "properties") {
      const split = layer === "theme" ? splitThemeBlock : splitUtility;
      addRules(layer, parseTopLevelCssItems(item.body).flatMap(split));
    }
  }
  return { rules, properties };
}

/** Minifies each rule on its own. One rule can become more than one. */
function minifyRules(rules: SourceRule[]): string[][] {
  const minified: string[][] = rules.map(() => []);
  const { code } = optimize(
    rules.map(({ css }, index) => `@layer rule-${index} { ${css} }`).join("\n"),
    { minify: true },
  );
  for (const item of parseTopLevelCssItems(code)) {
    const index = /^rule-(\d+)$/.exec(
      LAYER_HEADER.exec(item.header)?.[1] ?? "",
    )?.[1];
    if (index == null) {
      throw new Error(
        `The minifier moved a rule out of its layer: ${item.raw}`,
      );
    }
    for (const { raw } of parseTopLevelCssItems(item.body)) {
      const { shadowRootCss } = toShadowRootStyles(raw);
      if (shadowRootCss.includes("\n")) {
        throw new Error(`A minified rule has more than one line: ${raw}`);
      }
      minified[Number(index)].push(shadowRootCss);
    }
  }
  return minified;
}

/**
 * The rules of a whole build with their places, in the form for shadow roots.
 *
 * Tailwind sorts the utilities of one sheet so that, for example, `px-4` wins
 * over `p-2`. The chunks of a build load in any order, so each rule carries
 * its place in the sheet that has all of them.
 */
class BuildRules {
  private readonly build: string;
  private readonly placed = new Map<string, string[]>();

  constructor(sheet: string) {
    const { rules } = splitSheet(sheet);
    const minified = minifyRules(rules);
    let place = 0;
    rules.forEach(({ key }, index) => {
      this.placed.set(key, [
        ...(this.placed.get(key) ?? []),
        ...minified[index].map((css) => `${place++} ${css}`),
      ]);
    });
    this.build = createHash("sha256")
      .update(JSON.stringify([...this.placed]))
      .digest("hex")
      .slice(0, 12);
  }

  /** What a chunk brings, or null when its sheet is empty. */
  pick(sheet: string): UiChunkRules | null {
    const { rules, properties } = splitSheet(sheet);
    if (rules.length === 0 && properties.length === 0) {
      return null;
    }
    const layers = new Map<string, Set<string>>();
    for (const { layer, key, css } of rules) {
      const placed = this.placed.get(key);
      if (!placed) {
        throw new Error(`The sheet of the build has no rule ${css}`);
      }
      layers.set(layer, new Set([...(layers.get(layer) ?? []), ...placed]));
    }
    return {
      build: this.build,
      layers: Object.fromEntries(
        [...layers].map(([layer, placed]) => [layer, [...placed].join("\n")]),
      ),
      properties: properties.join("\n"),
    };
  }
}

/** Keeps the last result, because most edits in a watch build change no class. */
export class ShadowRootRules {
  private last: { sheet: string; rules: BuildRules } | null = null;

  read(sheet: string): BuildRules {
    if (this.last?.sheet !== sheet) {
      this.last = { sheet, rules: new BuildRules(sheet) };
    }
    return this.last.rules;
  }
}
