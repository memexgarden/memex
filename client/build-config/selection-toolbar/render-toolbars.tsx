import { renderToStaticMarkup } from "react-dom/server";
import { SelectionToolbar } from "@/features/in-page-ui/ui/highlighting-tooltip/selection-toolbar";
import { mergedClassNames } from "./recording-class-names";

/** Renders every look of the toolbar for selected text. */
export function readMergedClassNames(): Record<string, string> {
  for (const kind of ["text", "pdf-image", "drawing", "highlight"] as const) {
    for (const loadError of [null, "error"]) {
      renderToStaticMarkup(
        <SelectionToolbar
          kind={kind}
          canDelete
          color="yellow"
          isColorPickerOpen={false}
          waiting={[]}
          loadError={loadError}
          onRetry={() => {}}
          onAction={() => {}}
          onColor={() => {}}
          onMore={() => {}}
          colorButtonRef={null}
          moreButtonRef={null}
        />,
      );
    }
  }
  return mergedClassNames;
}
