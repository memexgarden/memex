import type { JSONContent } from "@tiptap/core";

export function remapContentReferenceId(
  node: JSONContent,
  fromId: string,
  toId: string,
): JSONContent {
  if (fromId === toId) return node;
  const attrs = node.attrs;
  let nextAttrs = attrs;
  if (attrs && (attrs.contentId === fromId || attrs.content_id === fromId)) {
    nextAttrs = {
      ...attrs,
      ...(attrs.contentId === fromId ? { contentId: toId } : {}),
      ...(attrs.content_id === fromId ? { content_id: toId } : {}),
    };
  }
  const nextContent = Array.isArray(node.content)
    ? node.content.map((child) => remapContentReferenceId(child, fromId, toId))
    : node.content;
  return nextAttrs !== attrs || nextContent !== node.content
    ? {
        ...node,
        ...(nextAttrs !== undefined ? { attrs: nextAttrs } : {}),
        ...(nextContent !== undefined ? { content: nextContent } : {}),
      }
    : node;
}
