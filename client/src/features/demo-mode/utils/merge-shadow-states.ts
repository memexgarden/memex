import { mergeContentEntityReferences } from "@app/common/features/page-interactions/types";
import type { TagFolder } from "@/features/tag-picker/types";
import type { DemoShadowState } from "../logic/demo-shadow-background-logic";

/** Keeps the entries of both. For an entry in both, the later change wins. */
function mergeEntries<Entry extends { updated_at?: number }>(
  older: Record<string, Entry>,
  newer: Record<string, Entry>,
): Record<string, Entry> {
  const merged = { ...older };
  for (const [id, entry] of Object.entries(newer)) {
    const current = merged[id];
    if (!current || (entry.updated_at ?? 0) >= (current.updated_at ?? 0)) {
      merged[id] = entry;
    }
  }
  return merged;
}

function mergeFolders(
  older: Record<string, TagFolder>,
  newer: Record<string, TagFolder>,
): Record<string, TagFolder> {
  const merged = mergeEntries(older, newer);
  for (const [id, folder] of Object.entries(merged)) {
    const other = folder === newer[id] ? older[id] : newer[id];
    const memberIds = new Set(folder.members.map((member) => member.id));
    const missing =
      other?.members.filter((member) => !memberIds.has(member.id)) ?? [];
    if (missing.length > 0) {
      merged[id] = {
        ...folder,
        members: [...folder.members, ...missing].map((member, index) => ({
          ...member,
          position: index + 1,
        })),
      };
    }
  }
  return merged;
}

/**
 * Joins the saves of two tabs of one demo. The demo only adds and changes
 * entries, so an entry that one state lacks was never deleted.
 */
export function mergeDemoShadowStates(
  older: DemoShadowState,
  newer: DemoShadowState,
): DemoShadowState {
  const references = { ...older.referencesByContentEntityId };
  for (const [id, added] of Object.entries(newer.referencesByContentEntityId)) {
    const current = references[id];
    references[id] = {
      contentEntityIds: mergeContentEntityReferences(
        current?.contentEntityIds,
        added.contentEntityIds,
      ),
      tagIds: [...new Set([...(current?.tagIds ?? []), ...added.tagIds])],
    };
  }
  return {
    tagEntities: mergeEntries(older.tagEntities, newer.tagEntities),
    tagFolders: mergeFolders(older.tagFolders, newer.tagFolders),
    contentEntities: mergeEntries(older.contentEntities, newer.contentEntities),
    referencesByContentEntityId: references,
  };
}
