import { onTestFinished } from "vitest";

export function showTestPage(
  url: string,
  { contentType = "text/html", body = "" } = {},
): void {
  const { happyDOM } = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  const before = window.location.href;
  happyDOM.setURL(url);
  Object.defineProperty(document, "contentType", {
    configurable: true,
    value: contentType,
  });
  document.body.innerHTML = body;
  onTestFinished(() => {
    happyDOM.setURL(before);
    Reflect.deleteProperty(document, "contentType");
    document.body.innerHTML = "";
  });
}

export const PDF_PAGE = { contentType: "application/pdf" };
export const PDF_JS_PAGE = {
  body: '<div id="viewer" class="pdfViewer"></div>',
};
