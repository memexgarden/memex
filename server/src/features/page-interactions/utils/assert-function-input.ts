type FieldType = "boolean" | "string" | "list" | "string-list";

const DESCRIPTIONS: Record<FieldType, string> = {
  boolean: "true or false",
  string: "a string",
  list: "a list",
  "string-list": "a list of strings",
};

function hasType(value: unknown, type: FieldType): boolean {
  if (type === "string" || type === "boolean") return typeof value === type;
  return (
    Array.isArray(value) &&
    (type === "list" || value.every((item) => typeof item === "string"))
  );
}

function invalidInput(message: string): Error {
  return Object.assign(new Error(message), { httpStatus: 400 });
}

type InputFields = {
  required?: Record<string, FieldType>;
  optional?: Record<string, FieldType>;
};

/** The first field of a wrong type. Only a required field cannot be absent. */
export function findInputProblem(
  input: unknown,
  fields: InputFields,
): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return "The input must be an object";
  }
  const values = input as Record<string, unknown>;
  for (const [name, type] of Object.entries(fields.required ?? {})) {
    if (!hasType(values[name], type)) {
      return `${name} must be ${DESCRIPTIONS[type]}`;
    }
  }
  for (const [name, type] of Object.entries(fields.optional ?? {})) {
    if (values[name] != null && !hasType(values[name], type)) {
      return `${name} must be ${DESCRIPTIONS[type]}`;
    }
  }
  return null;
}

export function assertFunctionInput(input: unknown, fields: InputFields): void {
  const problem = findInputProblem(input, fields);
  if (problem) throw invalidInput(problem);
}
