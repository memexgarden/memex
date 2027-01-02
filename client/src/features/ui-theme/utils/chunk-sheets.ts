/**
 * The utility classes of one output chunk, which the build
 * (`build-config/plugins/chunk-utilities.ts`) appends to the chunk's code as a
 * registration. The foundation stylesheet (theme tokens, reset, fonts) does
 * not carry utilities; every chunk brings the ones its own modules use.
 */
export type UiChunkSheet = UiChunkRules | UiChunkLink;

/** Shadow-root builds put the rules in the chunk. */
export interface UiChunkRules {
  /** Names the build. A place counts only among the rules of one build. */
  build: string;
  /**
   * The rules by cascade layer, one per line: the place of the rule in the
   * whole sheet of the build, a space and the CSS. The key `""` has the rules
   * outside all layers, such as `@keyframes`.
   */
  layers: Record<string, string>;
  /** The initial values of Tailwind's `--tw-*` properties, one per line. */
  properties: string;
}

/** Document builds link the emitted stylesheet. */
interface UiChunkLink {
  href: string;
}

/**
 * The `Symbol.for` key of the queue on the global object; the build writes the
 * same one. Change it when the shape of a sheet changes: after an update of the
 * extension, the code of the earlier version can still run on the page.
 */
export const UI_CHUNK_SHEETS_KEY = "memex.uiChunkRules";
