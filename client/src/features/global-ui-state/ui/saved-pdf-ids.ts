import { remapContentReferenceId } from "@/features/core/utils/remap-content-reference-id";
import type { SaveNoteToPageRequest } from "./annotation-save-types";

type NoteTarget = Pick<
  SaveNoteToPageRequest,
  "note" | "targetContentId" | "options"
>;

/**
 * The server chooses the ID of a PDF when it stores it. An open
 * editor can still have the ID from before.
 */
export class SavedPdfIds {
  private readonly savedIds = new Map<string, string>();

  private key(ownerId: string, draftId: string) {
    return JSON.stringify([ownerId, draftId]);
  }

  remember(ownerId: string, draftId: string, savedId: string): void {
    this.savedIds.set(this.key(ownerId, draftId), savedId);
  }

  get(ownerId: string, draftId: string): string | undefined {
    return this.savedIds.get(this.key(ownerId, draftId));
  }

  applyTo<Target extends NoteTarget>(ownerId: string, target: Target): Target {
    const { note, options, targetContentId } = target;
    const savedId = this.get(ownerId, targetContentId);
    if (!savedId) return target;
    return {
      ...target,
      note: remapContentReferenceId(note, targetContentId, savedId),
      targetContentId: savedId,
      ...(options?.referenceCacheKey === targetContentId
        ? { options: { ...options, referenceCacheKey: savedId } }
        : {}),
    };
  }
}
