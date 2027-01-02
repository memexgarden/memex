// Adapted from T3 Code 7ddc81d6: composerInlineTokenPaste.ts readPastedPlainText,
// ComposerPromptEditorTiptap.tsx insertMarkdownParagraphs/handlePaste/handleCopyCut,
// composer-rich-text-doc.ts buildTiptapContent's literal-text branch,
// and lib/composerContextReferences.ts inlineContextReferenceReplacement.
// Copyright (c) 2026 T3 Tools Inc., MIT; see ../../ai-chat/ui/t3code.LICENSE.
// Memex keeps its JSON schema, reference attributes and rich-note clipboard format.
import type { Content, JSONContent } from "@tiptap/core";
import type { Node as ProseMirrorNode, Slice } from "prosemirror-model";
import { YOUTUBE_TIMESTAMP_REFERENCE_TYPES } from "./youtube-timestamp-reference-types";
import { INLINE_CHIP_NODE_NAMES } from "./t3-composer-keyboard";
import { convertStorageContentToRuntime } from "./storage-content-conversion";

export function convertEditorContentToRuntime(
  {
    context,
    preserveVideoBlocks,
    editable,
  }: {
    context?: "notes" | "agent-chat";
    preserveVideoBlocks?: boolean;
    editable?: boolean;
  },
  ...params: Parameters<typeof convertStorageContentToRuntime>
): Content {
  const content = convertStorageContentToRuntime(...params);
  if (
    context === "notes" &&
    content &&
    typeof content === "object" &&
    !Array.isArray(content) &&
    content.type === "doc" &&
    content.content
  ) {
    if (!preserveVideoBlocks) return inlineNoteTimestamps(content);
    // Keep the display-only player out of the document the editor saves.
    return editable ? content : embedNoteVideo(content);
  }
  return context === "agent-chat"
    ? compactComposerReferences(content)
    : content;
}

export function readPastedPlainText(
  clipboardData: Pick<DataTransfer, "getData">,
): string {
  return clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
}

export function compactComposerReferences(content: Content): Content {
  if (content == null || typeof content === "string") return content;
  const transformNode = (
    node: JSONContent,
    parentType?: string,
  ): JSONContent => {
    if (
      node.type === "memex-inline-reference" ||
      node.type === "memex-block-reference"
    ) {
      const reference = {
        ...node,
        type: "memex-inline-reference",
        attrs: { ...node.attrs, renderType: "small" },
      };
      return parentType &&
        !["paragraph", "heading", "codeBlock"].includes(parentType)
        ? { type: "paragraph", content: [reference] }
        : reference;
    }
    return node.content
      ? {
          ...node,
          content: node.content.map((child) => transformNode(child, node.type)),
        }
      : node;
  };
  return Array.isArray(content)
    ? content.map((node) => transformNode(node, "doc"))
    : transformNode(content);
}

export function composerParagraphInsertion(
  content: JSONContent[],
): JSONContent[] {
  return content.length === 1 && content[0]?.type === "paragraph"
    ? (content[0].content ?? [])
    : content;
}

export function plainTextParagraphInsertion(text: string): JSONContent[] {
  return composerParagraphInsertion(
    text.split("\n").map((line) => ({
      type: "paragraph",
      ...(line ? { content: [{ type: "text", text: line }] } : {}),
    })),
  );
}

export function inlineChipInsertion(
  doc: ProseMirrorNode,
  range: { from: number; to: number },
  content: JSONContent[],
): { range: { from: number; to: number }; content: JSONContent[] } {
  const nextContent = [...content];
  const startsWithChip = INLINE_CHIP_NODE_NAMES.has(content[0]?.type ?? "");
  const endsWithChip = INLINE_CHIP_NODE_NAMES.has(content.at(-1)?.type ?? "");
  const $from = doc.resolve(range.from);
  const $to = doc.resolve(range.to);
  const before = $from.parent.inlineContent
    ? $from.parent.textBetween(0, $from.parentOffset, undefined, "\uFFFC")
    : "";
  const after = $to.parent.inlineContent
    ? $to.parent.textBetween(
        $to.parentOffset,
        $to.parent.content.size,
        undefined,
        "\uFFFC",
      )
    : "";
  if (startsWithChip && before.length > 0 && !/\s/.test(before.at(-1)!)) {
    nextContent.unshift({ type: "text", text: " " });
  }
  if (endsWithChip) nextContent.push({ type: "text", text: " " });
  return {
    range: {
      from: range.from,
      to: range.to + (endsWithChip && after.startsWith(" ") ? 1 : 0),
    },
    content: nextContent,
  };
}

export function clipboardContainsReferences(slice: Slice): boolean {
  let found = false;
  slice.content.descendants((node) => {
    if (
      INLINE_CHIP_NODE_NAMES.has(node.type.name) ||
      node.type.name === "memex-block-reference"
    ) {
      found = true;
    }
    return !found;
  });
  return found;
}

export function serializeComposerClipboardText(slice: Slice): string {
  return slice.content.textBetween(0, slice.content.size, "\n", (node) => {
    if (node.type.name === "hardBreak") return "\n";
    for (const key of [
      "title",
      "fallbackName",
      "label",
      "alt",
      "url",
      "contentId",
      "userId",
    ]) {
      const value: unknown = node.attrs[key];
      if (typeof value === "string" && value.length > 0) {
        return value;
      }
    }
    return node.textContent;
  });
}

// Older notes store the time as a block before the paragraph it introduces.
export function inlineNoteTimestamps(doc: JSONContent): JSONContent {
  const blocks = doc.content ?? [];
  const content: JSONContent[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const node = blocks[i]!;
    if (
      node.type !== "memex-block-reference" ||
      node.attrs?.referenceType !== "youtube-range-selector"
    ) {
      content.push(node);
      continue;
    }
    const time = {
      ...node,
      type: "memex-inline-reference",
      attrs: { ...node.attrs, renderType: "small" },
    };
    const next = blocks[i + 1];
    if (next?.type === "paragraph") {
      const rest = next.content ?? [];
      const separator =
        rest.length && !/^\s/.test(rest[0]?.text ?? "")
          ? [{ type: "text", text: " " }]
          : [];
      content.push({ ...next, content: [time, ...separator, ...rest] });
      i++;
    } else {
      content.push({ type: "paragraph", content: [time] });
    }
  }
  return { ...doc, content };
}

// A single-note card mounts its player in the first video block. New notes
// save that same reference inside a paragraph alongside the note text.
export function embedNoteVideo(doc: JSONContent): JSONContent {
  const blocks = doc.content ?? [];
  for (const [index, block] of blocks.entries()) {
    if (
      block.type === "memex-block-reference" &&
      YOUTUBE_TIMESTAMP_REFERENCE_TYPES.has(block.attrs?.referenceType)
    )
      return doc;
    if (block.type !== "paragraph" && block.type !== "heading") continue;
    const children = block.content ?? [];
    const at = children.findIndex(
      (child) =>
        child.type === "memex-inline-reference" &&
        YOUTUBE_TIMESTAMP_REFERENCE_TYPES.has(child.attrs?.referenceType),
    );
    if (at < 0) continue;
    const reference = children[at]!;
    if (reference.attrs?.referenceType !== "youtube-range-selector") return doc;
    return {
      ...doc,
      content: [
        ...blocks.slice(0, index),
        {
          ...reference,
          type: "memex-block-reference",
          attrs: { ...reference.attrs, renderType: "big" },
        },
        ...blocks.slice(index),
      ],
    };
  }
  return doc;
}
