import {
  getPromptTemplateContent,
  getPromptTemplateTextFromContent,
} from "@app/common/features/core/utils/settings/prompt-template-content";
import type { PromptTemplate } from "@app/common/features/prompt-templates/storage/types";

/** The text of the first prompt in the list, or "" without one. */
export function getDefaultPromptText(templates: PromptTemplate[]): string {
  const [first] = [...templates].sort((a, b) => a.orderPos - b.orderPos);
  return first
    ? getPromptTemplateTextFromContent(getPromptTemplateContent(first)).trim()
    : "";
}
