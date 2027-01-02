import type { ReactNode } from "react";
import type { Token, Tokens } from "marked";
import { lazyMarkdownParser } from "@/features/core/live/ui/lazy-ui-modules";
import { useLazyUIModule } from "@/features/core/live/ui/ui-capabilities";
import { Alert } from "@/features/core/ui/coss/alert";
import { Table } from "@/features/core/ui/coss/table";
import { TableBody } from "@/features/core/ui/coss/table";
import { TableCell } from "@/features/core/ui/coss/table";
import { TableHeader } from "@/features/core/ui/coss/table";
import { TableRow } from "@/features/core/ui/coss/table";
import { TableHead } from "@/features/core/ui/coss/table";

function renderTableCellInlineText(tokens?: Token[]): string {
  if (!tokens?.length) {
    return "";
  }
  return tokens
    .map((token) => {
      if ("tokens" in token && Array.isArray(token.tokens)) {
        return renderTableCellInlineText(token.tokens);
      }
      if (token.type === "br") {
        return "\n";
      }
      if ("text" in token && typeof token.text === "string") {
        return token.text;
      }
      return "";
    })
    .join("");
}

function getTableCellText(cell: Tokens.TableCell): string {
  const tokenText = renderTableCellInlineText(cell.tokens);
  return tokenText.length > 0 ? tokenText : cell.text;
}

function getTextSelectorMarkdownTokens(text: string): Token[] | null {
  const tokens = lazyMarkdownParser
    .getLoaded()
    ?.marked.lexer(text, { gfm: true });
  return tokens?.some((token) => token.type === "table") ? tokens : null;
}

/**
 * The text of a highlight that `mayHoldMarkdownTable`: a table when it holds
 * one, else `children`. The space stays empty while the parser loads, so the
 * raw text of a table never shows.
 */
export const TextSelectorTableQuote = ({
  text,
  children,
}: {
  text: string;
  children: ReactNode;
}) => {
  const { module, loadError } = useLazyUIModule(
    lazyMarkdownParser,
    "Failed to load the table of a highlight",
  );
  if (loadError != null) {
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Alert role="alert" variant="error">
          {loadError}
        </Alert>
        {children}
      </div>
    );
  }
  if (module == null) {
    return <div data-reference-loading="true" className="min-h-12" />;
  }
  const tokens = getTextSelectorMarkdownTokens(text);
  if (tokens == null) return children;
  return (
    <div className={"flex flex-col gap-2 w-full min-w-0"}>
      <>
        {tokens.map((token, index) => {
          const key = `text-selector-markdown-${index}`;
          if (token.type === "space") {
            return null;
          }
          if (token.type !== "table") {
            return (
              <div key={key} className={"whitespace-pre-wrap"}>
                <>{token.raw.trimEnd()}</>
              </div>
            );
          }
          const tableToken = token as Tokens.Table;
          return (
            <div key={key} className={"w-full min-w-0 overflow-x-auto"}>
              <>
                {
                  <Table className={"w-max min-w-full"}>
                    <>
                      <TableHeader>
                        <TableRow>
                          {tableToken.header.map(
                            (cell: Tokens.TableCell, cellIndex: number) => (
                              <TableHead
                                key={`${key}-head-${cellIndex}`}
                                {...(cell.align != null
                                  ? {
                                      align: cell.align,
                                    }
                                  : {})}
                              >
                                {getTableCellText(cell)}
                              </TableHead>
                            ),
                          )}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {tableToken.rows.map(
                          (row: Tokens.TableCell[], rowIndex: number) => (
                            <TableRow key={`${key}-row-${rowIndex}`}>
                              {row.map(
                                (cell: Tokens.TableCell, cellIndex: number) => (
                                  <TableCell
                                    key={`${key}-row-${rowIndex}-cell-${cellIndex}`}
                                    {...(cell.align != null
                                      ? {
                                          align: cell.align,
                                        }
                                      : {})}
                                  >
                                    {getTableCellText(cell)}
                                  </TableCell>
                                ),
                              )}
                            </TableRow>
                          ),
                        )}
                      </TableBody>
                    </>
                  </Table>
                }
              </>
            </div>
          );
        })}
      </>
    </div>
  );
};
