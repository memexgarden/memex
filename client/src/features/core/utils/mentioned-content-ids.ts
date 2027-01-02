import type { JSONContent } from "@app/common/features/core/types/tiptap-json-content";

const ID_ATTRS = [
  "contentId",
  "content_id",
  "selectorId",
  "selector_id",
  "imageId",
  "image_id",
];

/**
 * The content that the chips of a text name. Stored text has them as blocks,
 * the text of a live editor has them inline.
 */
export function getMentionedContentIds(node: JSONContent): string[] {
  const attrs: Record<string, unknown> = node.attrs ?? {};
  return [
    ...ID_ATTRS.map((key) => attrs[key]).filter(
      (id): id is string => typeof id === "string" && id !== "",
    ),
    ...(node.content ?? []).flatMap(getMentionedContentIds),
  ];
}
