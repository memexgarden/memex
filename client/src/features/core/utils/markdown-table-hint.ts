/** The row of dashes that each GFM table has below its header. */
const TABLE_DELIMITER_ROW = /^[ \t]*[|:-][ \t|:-]*$/m;

/**
 * Whether the text can hold a Markdown table. Only then the Markdown parser is
 * necessary to find out, so it stays unloaded for almost all highlights.
 */
export const mayHoldMarkdownTable = (text: unknown): text is string =>
  typeof text === "string" &&
  text.includes("|") &&
  TABLE_DELIMITER_ROW.test(text);
