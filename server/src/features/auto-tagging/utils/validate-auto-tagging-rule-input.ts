import { isAutoTaggingConditionExpression } from "@app/common/features/auto-tagging/types";
import { isPersistedContentEntityType } from "@app/common/features/content-entity-types/types";

class InvalidAutoTaggingRuleError extends Error {
  readonly httpStatus = 400;
  readonly errorCode = "invalid_auto_tagging_rule";

  constructor(message: string) {
    super(message);
    this.name = "InvalidAutoTaggingRuleError";
  }
}

// Any version, as the database accepts them.
const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const isUuid = (value: unknown) =>
  typeof value === "string" && UUID_PATTERN.test(value);

/** Storage trims these IDs and leaves out the blank ones. */
const isTagIdEntry = (value: unknown) =>
  typeof value === "string" && (value.trim() === "" || isUuid(value.trim()));

const isArrayOf = (value: unknown, isItem: (item: unknown) => boolean) =>
  Array.isArray(value) && value.every(isItem);

const FIELD_CHECKS: Array<
  [field: string, isValid: (value: unknown) => boolean, problem: string]
> = [
  ["id", isUuid, "must be a UUID"],
  ["tag_id", isUuid, "must be a UUID"],
  [
    "add_tag_ids",
    (value) => isArrayOf(value, isTagIdEntry),
    "must be an array of UUIDs",
  ],
  ["enabled", (value) => typeof value === "boolean", "must be a boolean"],
  [
    "text_queries",
    (value) => isArrayOf(value, (item) => typeof item === "string"),
    "must be an array of strings",
  ],
  ["ai_prompt", (value) => typeof value === "string", "must be a string"],
  [
    "content_types",
    (value) =>
      isArrayOf(
        value,
        (item) =>
          typeof item === "string" && isPersistedContentEntityType(item),
      ),
    "must be an array of supported content types",
  ],
  // An invalid condition would be stored and then ignored by the rule.
  [
    "condition_expression",
    isAutoTaggingConditionExpression,
    "is not a valid condition",
  ],
];

/** Throws an error with status 400 for a rule that cannot work. */
export function validateAutoTaggingRuleInput(data: unknown): void {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new InvalidAutoTaggingRuleError("data is required");
  }
  const fields = data as Record<string, unknown>;
  for (const [field, isValid, problem] of FIELD_CHECKS) {
    // `null` means the default, as before.
    if (fields[field] != null && !isValid(fields[field])) {
      throw new InvalidAutoTaggingRuleError(`${field} ${problem}`);
    }
  }
  const addTagIds = (fields.add_tag_ids ?? []) as string[];
  if (!fields.tag_id && !addTagIds.some((tagId) => tagId.trim())) {
    throw new InvalidAutoTaggingRuleError(
      "At least one tag is required for auto-tagging",
    );
  }
}
