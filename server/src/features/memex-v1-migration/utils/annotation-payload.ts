import type { SaveContentInput } from "@app/common/features/page-interactions/handlers/types";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import type { JSONContent } from "@app/common/features/core/types/tiptap-json-content";
import { Effect } from "effect";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { attempt } from "../../core/utils/attempt";
import { sniffRasterImageMimeType } from "../../core/utils/raster-image/types";
import { removeUnavailableAnnotationImageReferences } from "./annotation-images";
import {
  MEMEX_V1_FIREBASE_PROJECT_ID,
  type MemexV1AnnotationImage,
  type MemexV1ProjectedAnnotation,
} from "./contracts";
import type { MemexV1FirestoreSource } from "./source";
import { convertSvgToWebp, isSvg } from "./svg-annotation-image-conversion";

type ImageAsset = { bytes: Uint8Array; contentType: string };

const STORED_IMAGE_TYPES = new Set<string | null>([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

/** An escape stands for one byte, so the data of an image is not always text. */
function decodeEmbeddedImage(dataUrl: string): Uint8Array {
  const start = dataUrl.indexOf(",") + 1;
  const bytes = Buffer.from(
    dataUrl
      .slice(start)
      .replace(/[^\p{ASCII}]+/gu, encodeURIComponent)
      .replace(/%([\da-f]{2})/gi, (_, hex: string) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      ),
    "latin1",
  );
  return /;base64,$/i.test(dataUrl.slice(0, start))
    ? Buffer.from(bytes.toString("latin1"), "base64")
    : bytes;
}

export function readImage(
  context: { source: Pick<MemexV1FirestoreSource, "readAnnotationImage"> },
  image: MemexV1AnnotationImage,
  deps: Pick<FunctionHandlerDeps, "services">,
): Effect.Effect<ImageAsset, unknown> {
  const { sourceUrl } = image;
  return attempt(async (): Promise<Pick<ImageAsset, "bytes">> => {
    if (sourceUrl) {
      return deps.services.images.fetchRemoteImageAsset(sourceUrl);
    }
    return /^data:image\//i.test(image.sourceId)
      ? { bytes: decodeEmbeddedImage(image.sourceId) }
      : context.source.readAnnotationImage(image.sourceId);
  }).pipe(
    Effect.flatMap(({ bytes }) =>
      sniffRasterImageMimeType(bytes) === null && isSvg(bytes)
        ? convertSvgToWebp(bytes)
        : Effect.succeed(bytes),
    ),
    Effect.flatMap((bytes) => {
      // V1 can name another type than the file has.
      const contentType = sniffRasterImageMimeType(bytes);
      return contentType && STORED_IMAGE_TYPES.has(contentType)
        ? Effect.succeed({ bytes, contentType })
        : Effect.fail(
            new Error(`V1 image ${image.sourceId} has no supported type`),
          );
    }),
  );
}

/** The content of an image whose file is stored under the ID of the image. */
export function imageEntity(
  image: MemexV1AnnotationImage,
  annotation: MemexV1ProjectedAnnotation,
) {
  return {
    id: image.id,
    type: "image" as const,
    asset_id: image.id,
    is_reference: true,
    created_at: Date.parse(annotation.createdAt),
    updated_at: Date.parse(annotation.updatedAt),
  };
}

/** The save of a note or highlight, without the images that V1 lost. */
export function annotationPayload({
  annotation,
  targetContentId,
  tagIds,
  unavailableImageIds,
}: {
  annotation: MemexV1ProjectedAnnotation;
  targetContentId: string;
  tagIds: string[];
  unavailableImageIds: { has(imageId: string): boolean };
}) {
  const images = annotation.images ?? [];
  const availableImages = images.filter(
    (image) => !unavailableImageIds.has(image.id),
  );
  const unavailableReferenceIds = new Set(
    images
      .filter((image) => unavailableImageIds.has(image.id))
      .flatMap((image) => [
        image.id,
        ...(image.selectorId ? [image.selectorId] : []),
      ]),
  );
  const dates = {
    created_at: Date.parse(annotation.createdAt),
    updated_at: Date.parse(annotation.updatedAt),
  };
  const metadata = annotation.selector?.metadata;
  const selectorMetadata =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? metadata
      : {};
  return {
    data: {
      id: annotation.id,
      type: "annotation",
      private: true,
      external_id: annotation.externalId,
      content: removeUnavailableAnnotationImageReferences(
        annotation.content as JSONContent,
        unavailableReferenceIds,
      ),
      text: annotation.text,
      tag_ids: [...new Set(tagIds)],
      ...dates,
      migration_source: {
        project_id: MEMEX_V1_FIREBASE_PROJECT_ID,
        collection: "personalAnnotation",
        source_id: annotation.sourceId,
      },
    } as ContentEntity,
    relatedContentIds: [
      targetContentId,
      ...(annotation.selector ? [annotation.selector.id] : []),
      ...availableImages.flatMap((image) => [
        image.id,
        ...(image.selectorId ? [image.selectorId] : []),
      ]),
    ],
    unsavedReferences: [
      ...(annotation.selector
        ? [
            {
              clientReferenceId: annotation.selector.id,
              relationship_type: "selector" as const,
              entity: {
                ...selectorMetadata,
                id: annotation.selector.id,
                type: "selector",
                target_id: targetContentId,
                ...dates,
                unsaved: true,
              } as ContentEntity & { unsaved: true },
            },
          ]
        : []),
      ...availableImages.flatMap((image) =>
        image.selectorId
          ? [
              {
                clientReferenceId: image.selectorId,
                relationship_type: "selector" as const,
                entity: {
                  id: image.selectorId,
                  type: "selector" as const,
                  selector_type: "video_screenshot" as const,
                  target_id: targetContentId,
                  image_id: image.id,
                  start_time: image.startTime!,
                  ...dates,
                  unsaved: true as const,
                },
              },
            ]
          : [],
      ),
    ],
    skipBilling: true,
  } satisfies SaveContentInput;
}
