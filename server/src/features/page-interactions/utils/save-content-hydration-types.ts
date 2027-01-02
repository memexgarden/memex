import type {
  ContentEntity,
  SaveContentOutput,
} from "./save-content-entity-shared";
import type {
  SaveContentInputInternal,
  SaveReferencedContent,
} from "../logic/types";

export type QuotedPost = {
  save: () => Promise<SaveContentOutput>;
  /** The field that names the quoted post, when its id is not known before. */
  linkField?: "quote_post";
};

/** What a type specific fetch changes in the save. */
export type SaveContentHydration = {
  postAliasKeys?: string[];
  storedPostId?: string;
  entityData: Partial<ContentEntity>;
  contentType?: string;
  /** Fetched content that the reply includes after the saved references. */
  fetchedEntities?: ContentEntity[];
  /** Metadata that the stored content takes over after the save. */
  metadataToRefresh?: Partial<ContentEntity>;
  /** The quoted post, which the save stores after this one. */
  quotedPost?: QuotedPost;
};

/** The input of a type specific fetch. It returns null when it changes nothing. */
export type SaveContentHydrationInput = {
  payload: SaveContentInputInternal;
  contentType: string;
  entityData: Partial<ContentEntity>;
  externalId: SaveContentInputInternal["data"]["external_id"];
  existingEntity: ContentEntity | null;
  authUserId: string;
  /** Saves a quoted post or another content item through the save flow. */
  saveReferencedContent: SaveReferencedContent;
};
