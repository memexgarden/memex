function replaceEnvironmentValue(source, key, value) {
  if (/[\r\n\0]/.test(value)) {
    throw new Error(`${key} contains a control character`);
  }
  const line = `${key}=${value}`;
  const expression = new RegExp(`^${key}=.*$`, "m");
  return expression.test(source)
    ? source.replace(expression, () => line)
    : `${source.replace(/\n*$/, "\n")}${line}\n`;
}

/** Sets values in the text of an environment file and keeps its other lines. */
export const replaceEnvironmentValues = (source, values) =>
  Object.entries(values).reduce(
    (text, [name, value]) => replaceEnvironmentValue(text, name, value),
    source,
  );
