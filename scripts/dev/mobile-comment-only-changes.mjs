import ts from "typescript";

// Tags that only document. Any other `@word` in a comment can be an
// instruction to a tool, such as `@ts-expect-error` or `@vite-ignore`.
const documentationTag =
  /@(?:default|defaultValue|deprecated|example|link|linkcode|param|remarks|returns?|see|throws)\b/g;
const directives = [
  /^\/\/\//,
  /^\/[/*]\s*[!#@]/,
  /[@#](?:__)?[a-z]/i,
  // `eslint-disable-line`, `prettier-ignore`, `istanbul ignore next`.
  /\b(?:ignore|disable|enable)(?:-|\b)/i,
  // `webpackChunkName: "x"`, `cspell:words`, `sourceMappingURL=`.
  /^\/[/*][\s*]*[a-z][\w-]*[:=]/,
  /^\/[/*][\s*]*(?:eslint|exported|globals?|jshint|jslint|noinspection|oxlint)\b/,
];

/** Unknown markers count as directives, so a doubt starts the phone tests. */
function isDirective(comment) {
  const text = comment.replace(documentationTag, "");
  return directives.some((pattern) => pattern.test(text));
}

/**
 * The syntax tree of a file as text, and its directives with their place.
 * Null when the file has a syntax error or bytes that are not UTF-8.
 */
export function readCode(file, text) {
  const source = ts.createSourceFile(
    file,
    text,
    {
      languageVersion: ts.ScriptTarget.ESNext,
      // Documentation comments are then comments, not nodes of the tree.
      jsDocParsingMode: ts.JSDocParsingMode.ParseNone,
    },
    true,
  );
  if (source.parseDiagnostics.length || text.includes("\uFFFD")) return null;
  const line = (position) =>
    source.getLineAndCharacterOfPosition(position).line;
  const code = [ts.getShebang(text) ?? ""];
  const visit = (node) => {
    const children = node.getChildren(source);
    // The kinds and the number of children keep the structure. A line break in
    // a comment can end a statement without a change of any token.
    code.push(node.kind, children.length);
    if (children.length) {
      children.forEach(visit);
      return;
    }
    if (node.kind === ts.SyntaxKind.JsxText) {
      code.push(node.getFullText(source));
      return;
    }
    code.push(node.getText(source));
    const start = node.getStart(source);
    const comments = new Map(
      [
        ...(ts.getTrailingCommentRanges(text, node.pos) ?? []),
        ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
      ]
        .filter(({ end }) => end <= start)
        .map((range) => [range.pos, range]),
    );
    for (const { pos, end } of comments.values()) {
      const comment = text.slice(pos, end);
      if (isDirective(comment)) {
        // The distances to the code before and after it can decide which line
        // a directive applies to.
        code.push(comment, line(pos) - line(node.pos), line(start) - line(end));
      }
    }
  };
  visit(source);
  return JSON.stringify(code);
}

export function onlyCommentsDiffer(file, before, after) {
  if (!/\.tsx?$/.test(file) || before === after) return false;
  const code = readCode(file, before);
  return code !== null && code === readCode(file, after);
}
