// @vitest-environment happy-dom
// Without an origin the frame gets no viewer bridge, whose styles only a build
// has.
// @vitest-environment-options { "url": "about:blank" }
import { expect, it } from "vitest";
import { LANDING_DEMO_DEFAULT_SLUG } from "@app/common/features/demo-mode/types";
import { LANDING_DEMO_YOUTUBE_VIDEO_ID } from "@/features/demo-mode/types";
import { getStaticDemoWebViewerHtml } from "../utils/demo-pages";
import {
  WebDocumentRendererLogic,
  type WebDocumentRendererLogicDependencies,
} from "./web-document-renderer-logic";

const sourceUrl = `https://www.youtube.com/watch?v=${LANDING_DEMO_YOUTUBE_VIDEO_ID}`;
const bundledHtml = getStaticDemoWebViewerHtml({
  demoId: LANDING_DEMO_DEFAULT_SLUG,
  sourceUrl,
})!;

function render(html: string) {
  const resolvedDocument = {
    sourceUrl,
    entity: { title: "Demo" },
    document: { mode: "snapshot", html },
  } as unknown as WebDocumentRendererLogicDependencies["resolvedDocument"];
  const logic = new WebDocumentRendererLogic({
    initialInputs: {
      context: { globalLogic: { state: { colorTheme: "light" } } },
      resolvedDocument,
    },
  } as unknown as ConstructorParameters<typeof WebDocumentRendererLogic>[0]);
  return {
    inline: logic.getInlineDocumentHtml(resolvedDocument, logic.state),
    sandboxed: logic.getSrcDoc(resolvedDocument, logic.state),
  };
}

it("shows only the unchanged bundled demo outside the sandboxed frame", () => {
  const bundled = render(bundledHtml);
  expect(bundled.inline).not.toBeNull();
  expect(bundled.sandboxed).toBeNull();

  const changed = render(
    bundledHtml.replace("</body>", "<p>One more element</p></body>"),
  );
  expect(changed.inline).toBeNull();
  expect(changed.sandboxed).toContain("One more element");
});
