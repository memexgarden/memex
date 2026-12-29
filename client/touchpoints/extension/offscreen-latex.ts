import { renderToString } from "katex";
import {
  MEMEX_OFFSCREEN_LATEX_RENDER,
  type LatexRenderResponseMessage,
  type OffscreenLatexRenderMessage,
} from "@/features/core/utils/latex-renderer/extension-messages";

chrome.runtime.onMessage.addListener(
  (
    message: OffscreenLatexRenderMessage,
    _sender,
    sendResponse: (response: LatexRenderResponseMessage) => void,
  ) => {
    if (message?.type !== MEMEX_OFFSCREEN_LATEX_RENDER) {
      return false;
    }

    try {
      sendResponse({
        type: "MEMEX_LATEX_RENDER_RESPONSE",
        requestId: message.requestId,
        html: renderToString(message.latex, message.options),
      });
    } catch (error) {
      sendResponse({
        type: "MEMEX_LATEX_RENDER_ERROR",
        requestId: message.requestId,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    return false;
  },
);
