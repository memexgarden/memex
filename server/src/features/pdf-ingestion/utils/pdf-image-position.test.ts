import { describe, expect, it } from "vitest";
import type { PdfRasterImage, PdfRect } from "../types";
import { buildPdfImagePositionMetadata } from "./pdf-image-position";
import { paperRecording } from "./test-pdf-ingestion-deps";

/** The images that the recorded paper has on a page, in their stored order. */
const imagesOfPage = (page: number): PdfRasterImage[] =>
  paperRecording.expected.contentEntities
    .filter(({ metadata }) => metadata.page_number === page)
    .toSorted((left, right) =>
      left.external_id.localeCompare(right.external_id),
    )
    .map(({ metadata }) => ({
      key: String(metadata.unpdf_image_key),
      width: Number(metadata.width),
      height: Number(metadata.height),
      channels: 3,
    }));

const [chart, table] = imagesOfPage(10);
const twins = imagesOfPage(5);
const icon = { width: 16, height: 16 };

/** Each block gets its own place on the page. */
const candidatesFor = (blocks: Array<{ width: number; height: number }>) => ({
  pageBounds: [0, 0, 100, 100] as PdfRect,
  vectors: [],
  imageBlocks: blocks.map(({ width, height }, index) => ({
    index: index + 1,
    bbox: [0, index * 10, 10, index * 10 + 10] as PdfRect,
    transform: null,
    image_dimensions: { width, height },
  })),
});

describe("the position of an extracted PDF image", () => {
  it("belongs to the image, also after a small image was filtered out", () => {
    const positionCandidates = candidatesFor([icon, chart, table]);

    expect(
      [chart, table].map((image) =>
        buildPdfImagePositionMetadata({
          positionCandidates,
          image,
          pageImages: [chart, table],
        }),
      ),
    ).toMatchObject([
      { bbox: [0, 10, 10, 20], match_confidence: "high" },
      { bbox: [0, 20, 10, 30], match_confidence: "high" },
    ]);
  });

  it.each([
    ["several blocks have its size", [chart, chart], [chart]],
    ["several images have its size", [twins[0]], twins],
    ["no block has its size", [icon, table], [chart, table]],
  ])("stays open when %s", (_name, blocks, pageImages) => {
    expect(
      buildPdfImagePositionMetadata({
        positionCandidates: candidatesFor(blocks),
        image: pageImages[0],
        pageImages,
      }),
    ).toEqual({
      source: "unmatched",
      page_bounds: [0, 0, 100, 100],
      image_dimensions: {
        width: pageImages[0].width,
        height: pageImages[0].height,
      },
      match_strategy: "none",
      match_confidence: "none",
    });
  });
});
