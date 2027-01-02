const MASK = "[REDACTED]";
const SECRET_HEADER =
  "x-[a-z0-9-]*(?:token|secret|key|jwt)|[a-z0-9_-]*(?:api[-_]?key|authorization|cookie)|set-auth-token";
// A log can flatten a header to `request.headers.Authorization.0`.
const SECRET_KEY = new RegExp(`(?:${SECRET_HEADER})(?:[.[]\\d+\\]?)?$`, "i");
// Plain text does not show where a value ends, so the rest of the line goes.
const HEADER_IN_TEXT = new RegExp(
  `((?<![a-z0-9_-])(?:${SECRET_HEADER})\\\\*["']?\\s*:\\s*)\\S.*$`,
  "i",
);
const SECRET_VARIABLE =
  /^(MEMEX_ADMIN_EMAILS|[A-Z0-9_]*(?:KEY|JWKS|SECRET|TOKEN|PASSWORD|PASS)[A-Z0-9_]*)=.*$/;
const BEARER = /(bearer\s+)[A-Za-z0-9._~+/=-]+/gi;
const SECRET_PARAMETER =
  /([?&](?:key|api_?key|token|token_hash|secret|client_secret|access_token|refresh_token|id_token|provider_token|provider_refresh_token|code|code_verifier|password)=)[^&"\s]+/gi;
const URL_PASSWORD = /(:\/\/[^:/@\s]+:)[^@/\s]+@/g;
const URL_QUERY = /(:\/\/[^"?\s]+\?)[^"\s]+/g;

const LINE_END = /\r?\n/;

function redactText(text) {
  return text
    .replace(SECRET_VARIABLE, `$1=${MASK}`)
    .replace(HEADER_IN_TEXT, `$1${MASK}`)
    .replace(BEARER, `$1${MASK}`)
    .replace(SECRET_PARAMETER, `$1${MASK}`)
    .replace(URL_PASSWORD, `$1${MASK}@`)
    .replace(URL_QUERY, `$1${MASK}`);
}

function redactLines(text) {
  return text.split(LINE_END).map(redactText).join("\n");
}

function redactJson(value) {
  if (typeof value === "string") return redactLines(value);
  if (Array.isArray(value)) return value.map(redactJson);
  if (value === null || typeof value !== "object" || JSON.isRawJSON(value))
    return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      redactLines(key),
      SECRET_KEY.test(key) && entry !== null && typeof entry !== "boolean"
        ? MASK
        : redactJson(entry),
    ]),
  );
}

function parseObject(text) {
  try {
    // A number keeps its text, because a large ID loses digits as a number.
    const value = JSON.parse(text, (_key, entry, { source }) =>
      typeof entry === "number" ? JSON.rawJSON(source) : entry,
    );
    return value !== null && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

function redactLine(line) {
  if (SECRET_VARIABLE.test(line)) return redactText(line);
  const whole = parseObject(line);
  if (whole !== undefined) return JSON.stringify(redactJson(whole));
  // The journal writes its own prefix before the JSON record of a service.
  const start = line.indexOf("{");
  const record = start < 0 ? undefined : parseObject(line.slice(start));
  if (record === undefined) return redactText(line);
  return redactText(line.slice(0, start)) + JSON.stringify(redactJson(record));
}

function redactLog(text) {
  const record = parseObject(text);
  if (record !== undefined && text.trimEnd().includes("\n"))
    return `${JSON.stringify(redactJson(record), null, 2)}\n`;
  return text.split(LINE_END).map(redactLine).join("\n");
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
process.stdout.write(redactLog(Buffer.concat(chunks).toString("utf8")));
