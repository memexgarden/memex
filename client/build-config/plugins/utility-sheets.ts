import { compile, optimize } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { createHash } from "crypto";
import { readFileSync, statSync } from "fs";
import { extname, resolve } from "path";
import { clientDir } from "../paths";
import {
  type CssItem,
  parseTopLevelCssItems,
  transformTailwindResponsiveLayers,
} from "./tailwind-responsive-layers";

const THEME_PATH = resolve(clientDir, "src/features/core/ui/theme.css");
const MAX_CACHED_SHEETS = 300;

/** `raw` is the compiled CSS for the dev server, which Vite processes further. */
type SheetOutput = "raw" | "optimized" | "minified";

export function isLayerOrderStatement(item: CssItem) {
  return item.kind === "statement" && /^@layer\b/.test(item.raw);
}

// The layers whose blocks list custom property declarations, one per line.
const DECLARATION_LAYER_HEADER = /^@layer\s+(?:theme|properties)$/;
const CUSTOM_PROPERTY_DECLARATION = /^--[\w-]+\s*:.*;$/;

function getDeclarationLines(item: CssItem) {
  return DECLARATION_LAYER_HEADER.test(item.header)
    ? item.body
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => CUSTOM_PROPERTY_DECLARATION.test(line))
    : [];
}

/**
 * A sheet's `theme` and `properties` blocks list every token or property that
 * its utilities use. Drops the declarations the foundation already carries; a
 * block with nothing left goes away.
 */
function dropKnownDeclarations(item: CssItem, known: Set<string>) {
  if (!DECLARATION_LAYER_HEADER.test(item.header)) {
    return item.raw;
  }
  const lines = item.raw.split("\n").filter((line) => !known.has(line.trim()));
  const raw = lines.join("\n");
  return getDeclarationLines({ ...item, body: raw }).length > 0 ? raw : null;
}

function modifiedTimes(files: Iterable<string>) {
  const times = new Map<string, number>();
  for (const file of files) {
    try {
      times.set(file, statSync(file).mtimeMs);
    } catch {
      times.set(file, -1);
    }
  }
  return times;
}

interface Foundation {
  /** Top-level rules the foundation sheet already carries. */
  items: Set<string>;
  /** The custom property declarations of its `theme` and `properties` layers. */
  declarations: Set<string>;
  dependencies: Map<string, number>;
}

/**
 * Compiles utilities against `theme.css` and keeps only what the foundation
 * sheet does not already carry.
 */
export class UtilitySheets {
  private foundation: Foundation | null = null;
  private loadingFoundation: Promise<Foundation> | null = null;
  private readonly sheets = new Map<string, string>();
  private readonly fileCandidates = new Map<
    string,
    { mtimeMs: number; size: number; candidates: string[] }
  >();
  private readonly scanner = new Scanner({});

  /** A new compiler: `build` is cumulative across calls on one compiler. */
  private async compileTheme() {
    const dependencies = new Set<string>();
    const compiler = await compile(`@import ${JSON.stringify(THEME_PATH)};`, {
      base: clientDir,
      onDependency: (file) => dependencies.add(file),
      shouldRewriteUrls: true,
    });
    return { compiler, dependencies };
  }

  private async loadFoundation(): Promise<Foundation> {
    const { compiler, dependencies } = await this.compileTheme();
    const items = parseTopLevelCssItems(compiler.build([]));
    this.sheets.clear();
    return {
      items: new Set(items.map((item) => item.raw)),
      declarations: new Set(items.flatMap(getDeclarationLines)),
      dependencies: modifiedTimes(dependencies),
    };
  }

  private isFoundationStale(foundation: Foundation) {
    for (const [file, mtimeMs] of foundation.dependencies) {
      if (modifiedTimes([file]).get(file) !== mtimeMs) {
        return true;
      }
    }
    return false;
  }

  private async getFoundation(): Promise<Foundation> {
    if (this.foundation && !this.isFoundationStale(this.foundation)) {
      return this.foundation;
    }
    this.loadingFoundation ??= this.loadFoundation()
      .then((foundation) => {
        this.foundation = foundation;
        return foundation;
      })
      .finally(() => {
        this.loadingFoundation = null;
      });
    return this.loadingFoundation;
  }

  /** The candidates of one source file; unchanged files come from the cache. */
  getFileCandidates(file: string): string[] {
    let stat;
    try {
      stat = statSync(file);
    } catch {
      return [];
    }
    const cached = this.fileCandidates.get(file);
    if (cached?.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.candidates;
    }
    const candidates = [
      ...new Set(
        this.scanner
          .getCandidatesWithPositions({
            content: readFileSync(file, "utf8"),
            extension: extname(file).slice(1),
          })
          .map(({ candidate }) => candidate),
      ),
    ];
    this.fileCandidates.set(file, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      candidates,
    });
    return candidates;
  }

  /**
   * The sheet for a set of candidates: the theme tokens, utilities and
   * `@property` rules that the foundation does not carry, split into the
   * responsive layers. Empty when no utility matched.
   */
  async buildSheet(
    candidates: Iterable<string>,
    output: SheetOutput,
  ): Promise<string> {
    const sorted = [...new Set(candidates)].sort();
    const key = createHash("sha1")
      .update(`${output}\n${sorted.join(" ")}`)
      .digest("hex");
    const foundation = await this.getFoundation();
    const cached = this.sheets.get(key);
    if (cached != null) {
      return cached;
    }

    const { compiler } = await this.compileTheme();
    // The foundation already has the base layer, fonts and every rule that
    // no utility changes. Layer order statements stay, so a sheet that a
    // browser applies before the foundation still orders its layers.
    const rules: string[] = [];
    let hasRules = false;
    for (const item of parseTopLevelCssItems(compiler.build(sorted))) {
      if (isLayerOrderStatement(item)) {
        rules.push(item.raw);
      } else if (!foundation.items.has(item.raw)) {
        const raw = dropKnownDeclarations(item, foundation.declarations);
        if (raw != null) {
          rules.push(raw);
          hasRules = true;
        }
      }
    }
    let sheet = "";
    if (hasRules) {
      sheet = transformTailwindResponsiveLayers(rules.join("\n"));
      if (output !== "raw") {
        sheet = optimize(sheet, { minify: output === "minified" }).code;
      }
    }
    if (this.sheets.size >= MAX_CACHED_SHEETS) {
      // Watch builds produce a new sheet for every edit.
      this.sheets.delete(this.sheets.keys().next().value!);
    }
    this.sheets.set(key, sheet);
    return sheet;
  }
}
