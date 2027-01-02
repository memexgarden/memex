import type { BackgroundModuleRemoteInterface } from "@/features/core/live/background-worker/common";
import type {
  PromptTemplate,
  PromptTemplateCollectionId,
} from "@app/common/features/prompt-templates/storage/types";

/** The first prompt of this account, "" without one, after each write and sync. */
export type PromptTemplatesBackgroundEvent = {
  type: "defaultPromptChanged";
  userId: string;
  text: string;
};

export type PromptTemplateWriteResult = "synced" | "sync-failed";

export interface PromptTemplatesBackgroundRemoteInterface extends BackgroundModuleRemoteInterface<PromptTemplatesBackgroundEvent> {
  savePromptTemplate(
    templates: PromptTemplate[],
    options?: { collectionId?: PromptTemplateCollectionId },
  ): Promise<PromptTemplateWriteResult>;
  getPromptTemplates(options?: {
    collectionId?: PromptTemplateCollectionId;
  }): Promise<PromptTemplate[] | null>;
  /**
   * The stored text of the first prompt, "" without one. With the account that
   * the caller shows, the read stays on the device: the check of the account
   * can wait for a new access token.
   */
  getDefaultPromptText(options?: { userId?: string }): Promise<string>;
  syncPromptTemplates(options?: {
    collectionId?: PromptTemplateCollectionId;
  }): Promise<PromptTemplate[]>;
  deletePromptTemplate(
    templateId: string,
    options?: { collectionId?: PromptTemplateCollectionId },
  ): Promise<PromptTemplateWriteResult>;
}

export interface PromptTemplatesBackgroundState {}
