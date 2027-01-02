/**
 * Core answers requests before the packaged application files load, so it
 * cannot use their logger. The text of an error can hold an address, a
 * password or content of a user, so only its type and position are written.
 */
function describeError(error) {
  if (!(error instanceof Error)) return "UnknownError";
  const code = /^[A-Z_\d]{1,48}$/.test(error.code) ? ` ${error.code}` : "";
  const frames = (error.stack ?? "")
    .split("\n")
    .filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line))
    .slice(0, 5);
  return [`${error.name}${code}`, ...frames].join("\n");
}

export const coreLogger = {
  error: (message, error) => console.error(message, describeError(error)),
};
