import config from "./extension.config.ts";
import { extensionParts } from "./extension/namespace.ts";

// Restrict discovery before e2e applies the caller's file and title filters.
// Passing the part's files as more positional arguments would select their union.
const [part] = extensionParts(process.env);
export default { ...config, tests: part.files };
