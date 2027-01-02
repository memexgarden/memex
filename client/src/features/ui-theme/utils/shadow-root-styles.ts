import {
  documentCssEdits as themeDocumentCssEdits,
  fontFaceRules as themeFontFaceRules,
  propertyDeclarations as themePropertyDeclarations,
  shadowRootCss as themeShadowRootCss,
} from "@/features/core/ui/theme.css?inline&memex-shadow-root";
import {
  documentCssEdits as resultCardContentDocumentCssEdits,
  fontFaceRules as resultCardContentFontFaceRules,
  propertyDeclarations as resultCardContentPropertyDeclarations,
  shadowRootCss as resultCardContentShadowRootCss,
} from "@/features/core/ui/components/result-card-frame/result-card-content.css?inline&memex-shadow-root";
import { resolveExtensionResourceUrl } from "../ui/font-loader";
import { undoShadowRootCssEdits } from "./shadow-root-css-edits";
import { FOUNDATION_STYLE_ATTRIBUTE, getUiStyleStore } from "./ui-style-store";

const FONT_FACES_STYLE_ATTRIBUTE = "data-memex-ui-font-faces";
const ROOT_RELATIVE_URL = /url\(\s*["']?\/(?!\/)([^"')]+)["']?\s*\)/g;

function attachFontFacesToDocument(targetDocument: Document): void {
  if (
    targetDocument.querySelector(`style[${FONT_FACES_STYLE_ATTRIBUTE}]`) != null
  ) {
    return;
  }

  const fontFacesCss = [
    ...themeFontFaceRules,
    ...resultCardContentFontFaceRules,
  ]
    .map((rule) =>
      rule.replace(ROOT_RELATIVE_URL, (_url, path: string) => {
        return `url("${resolveExtensionResourceUrl(path)}")`;
      }),
    )
    .join("\n");

  const style = targetDocument.createElement("style");
  style.setAttribute(FONT_FACES_STYLE_ATTRIBUTE, "true");
  style.textContent = fontFacesCss;
  (targetDocument.head ?? targetDocument.documentElement).appendChild(style);
}

/**
 * The stock styles target a document; injected UI renders in a shadow root on
 * a host page. The build changes the styles for shadow roots
 * (`build-config/plugins/shadow-root-styles.ts`); this joins the parts.
 */
function createFoundationStyle(targetDocument: Document): HTMLStyleElement {
  const declarations = [
    ...themePropertyDeclarations,
    ...resultCardContentPropertyDeclarations,
  ];
  const style = targetDocument.createElement("style");
  style.setAttribute(FOUNDATION_STYLE_ATTRIBUTE, "true");
  // Separate text nodes, so that no joined copy of the CSS stays in memory.
  style.append(
    themeShadowRootCss,
    resultCardContentShadowRootCss,
    `\n@layer properties { *, ::before, ::after, ::backdrop { ${declarations.join(" ")} } }\n`,
  );
  return style;
}

/**
 * Adds the Tailwind and coss styles to a shadow root that renders Memex UI.
 * Pages and documents that Memex owns import `app.css` directly instead.
 */
export function attachUiStylesToShadowRoot(shadowRoot: ShadowRoot): void {
  attachFontFacesToDocument(shadowRoot.ownerDocument);
  if (
    shadowRoot.querySelector(`style[${FOUNDATION_STYLE_ATTRIBUTE}]`) != null
  ) {
    return;
  }
  shadowRoot.prepend(createFoundationStyle(document));
  getUiStyleStore().attach(shadowRoot);
}

/**
 * Adds the Tailwind and coss styles to a document Memex renders into but does
 * not load through a bundled entry, such as the content viewer's iframe. Only
 * the `document` builds have the utilities for it, as links to stylesheets.
 * Never call this on a host page document; injected UI uses a shadow root.
 */
export function attachUiStylesToDocument(targetDocument: Document): void {
  if (
    targetDocument.head.querySelector(`style[${FOUNDATION_STYLE_ATTRIBUTE}]`) !=
    null
  ) {
    return;
  }

  const style = targetDocument.createElement("style");
  style.setAttribute(FOUNDATION_STYLE_ATTRIBUTE, "true");
  style.textContent =
    undoShadowRootCssEdits(themeShadowRootCss, themeDocumentCssEdits) +
    undoShadowRootCssEdits(
      resultCardContentShadowRootCss,
      resultCardContentDocumentCssEdits,
    );
  targetDocument.head.prepend(style);
  getUiStyleStore().attach(targetDocument);
}
