import { renderAnnotationResultCardContent } from "../content-types/annotation";
import { renderSelectorResultCardContent } from "../content-types/selector";
import type {
  ContentTypeRenderParams,
  ContentTypeRenderSpec,
} from "../content-types/render-spec";

export type ContentTypeBodiesModule = typeof import("./content-type-bodies");

/** Notes and highlights have their body in the card module. */
export const needsContentTypeBodies = ({
  type,
  fakeType,
  pendingSearchEntryDisplay,
}: {
  type: string;
  fakeType?: string;
  pendingSearchEntryDisplay?: string;
}): boolean =>
  (type !== "annotation" && type !== "selector") ||
  (fakeType === "pending-search-entry" &&
    pendingSearchEntryDisplay !== "entity");

export const renderResultCardContent = (
  params: ContentTypeRenderParams,
  contentTypeBodies: ContentTypeBodiesModule | null,
): ContentTypeRenderSpec => {
  if (needsContentTypeBodies(params.entity)) {
    return contentTypeBodies?.renderContentTypeBody(params) ?? {};
  }
  return params.entity.type === "annotation"
    ? renderAnnotationResultCardContent(params)
    : renderSelectorResultCardContent(params);
};
