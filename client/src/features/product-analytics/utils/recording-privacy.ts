import { toSafePageUrl } from "./safe-values";
import type { IsStyleClass } from "./style-classes";

/**
 * The filter that every recording passes before it leaves the browser. It
 * builds each event again from the parts listed here, so a part that is not
 * listed cannot leave, also when a new recorder version adds one.
 */

type Fields = Record<string, unknown>;

const EVENT = { full: 2, incremental: 3, meta: 4, custom: 5 };
const SOURCE = {
  mutation: 0,
  mouseMove: 1,
  mouseInteraction: 2,
  scroll: 3,
  viewportResize: 4,
  input: 5,
  touchMove: 6,
  styleSheetRule: 8,
  drag: 12,
  styleDeclaration: 13,
  adoptedStyleSheet: 15,
};
const NODE = { document: 0, documentType: 1, element: 2, text: 3 };

/**
 * Media and embedded pages can show saved content. A box of the same size
 * replaces them, and formulas, whose shape and colors come from what a person
 * wrote. Layout and sizes stay visible elsewhere, so an element that shows
 * HTML from outside, such as a saved page, needs `data-recording-block`. The
 * extension can put its interface into the page of a self-hosted server.
 */
const EXTENSION_HOST_IDS = [
  "memex-in-page-ui-host",
  "memex-in-page-standby-host",
  "memex-in-page-standby-toolbar-host",
];
export const RECORDING_BLOCK_SELECTOR = [
  "img, picture, video, audio, canvas, iframe, object, embed, .katex, [data-recording-block]",
  ...EXTENSION_HOST_IDS.map((id) => `#${id}`),
].join(", ");
const BLOCKED_TAGS = new Set([
  "img",
  "picture",
  "source",
  "video",
  "audio",
  "canvas",
  "iframe",
  "object",
  "embed",
]);

const PLAIN_ATTRIBUTES = new Set([
  "class",
  "role",
  "type",
  "rel",
  "media",
  "width",
  "height",
  "dir",
  "hidden",
  "disabled",
  "checked",
  "open",
  "colspan",
  "rowspan",
  "data-state",
  "data-slot",
  "data-side",
  "data-align",
  "data-orientation",
  "data-variant",
  "data-size",
  "data-theme",
  // The shapes of icons.
  "viewbox",
  "xmlns",
  "d",
  "fill",
  "fill-rule",
  "clip-rule",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "points",
  "transform",
  "preserveaspectratio",
  // The recorder's own sizes and positions.
  "rr_width",
  "rr_height",
  "rr_left",
  "rr_top",
  "rr_position",
  "rr_transform",
  "rr_display",
  "rr_scrollleft",
  "rr_scrolltop",
  "rr_open_mode",
]);
const CUSTOM_EVENTS = new Set([
  "$pageview",
  "$url_changed",
  "$session_id_change",
  "$session_starting",
  "$session_ending",
  "sessionIdle",
  "sessionNoLongerIdle",
  "browser offline",
  "browser online",
  "window hidden",
  "window visible",
]);

/**
 * Shows that text is there and if it is short, medium or long. More exact
 * lengths could tell which article or note a page shows.
 */
export function hideText(text: string): string {
  const { length } = text.trim();
  if (length === 0) return " ";
  const words = length <= 24 ? 2 : length <= 120 ? 8 : 24;
  return "***** ".repeat(words).trimEnd();
}

const CSS_COMMENT = /\/\*[\s\S]*?(?:\*\/|$)/g;
const CSS_ADDRESS =
  /url\(\s*(?:"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|(?:\\.|[^)\\])*)\s*\)?/gi;
// A selector such as [data-state="open"] keeps its word, or the page looks wrong.
const CSS_TEXT =
  /(\[[\w-]+[~|^$*]?=(?:"[\w-]{0,40}"|'[\w-]{0,40}')[^\]"']{0,2}\])|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?/g;

/** Keeps layout and colors. Drops addresses and text, such as a cover image or a label. */
export function hideStyleValues(css: string): string {
  return css
    .replace(CSS_COMMENT, "")
    .replace(CSS_ADDRESS, "none")
    .replace(CSS_TEXT, (_text, selector: string | undefined) =>
      selector ? selector : '""',
    );
}

/** A person writes the language of a code block, which ends its class names. */
const CODE_LANGUAGE = /(^|\s)language-.*$/is;

export function hideAttribute(
  name: string,
  value: string,
  isStyleClass: IsStyleClass,
): string {
  const key = name.toLowerCase();
  if (key === "style" || key === "_csstext") return hideStyleValues(value);
  if (key === "class")
    return value
      .replace(CODE_LANGUAGE, "")
      .split(/\s+/)
      .filter((className) => className && isStyleClass(className))
      .join(" ");
  if (key === "rel") return value === "stylesheet" ? value : "";
  return PLAIN_ATTRIBUTES.has(key) ? value : "";
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function list(value: unknown): Fields[] {
  return Array.isArray(value) ? value.filter(isFields) : [];
}

function pick(from: Fields, keys: string[]): Fields {
  const picked: Fields = {};
  for (const key of keys) {
    const value = from[key];
    if (
      typeof value === "number" ||
      typeof value === "boolean" ||
      value === null
    )
      picked[key] = value;
  }
  return picked;
}

function safeAttributes(
  attributes: unknown,
  isStyleClass: IsStyleClass,
): Fields {
  const safe: Fields = {};
  if (!isFields(attributes)) return safe;
  for (const [name, value] of Object.entries(attributes)) {
    const key = name.toLowerCase();
    if (typeof value === "string") {
      const shown = hideAttribute(name, value, isStyleClass);
      if (shown) safe[name] = shown;
    } else if (key === "style" && isFields(value)) {
      // A change to single style properties: [value, priority] or a removal.
      safe[name] = Object.fromEntries(
        Object.entries(value).map(([property, change]) => [
          property,
          typeof change === "string"
            ? hideStyleValues(change)
            : Array.isArray(change)
              ? change.map((part) => hideStyleValues(String(part)))
              : false,
        ]),
      );
    } else if (
      PLAIN_ATTRIBUTES.has(key) &&
      (typeof value === "number" ||
        typeof value === "boolean" ||
        value === null)
    ) {
      safe[name] = value;
    }
  }
  return safe;
}

function isBlockedElement(tagName: string, attributes: unknown): boolean {
  if (BLOCKED_TAGS.has(tagName)) return true;
  if (!isFields(attributes)) return false;
  const classes = String(attributes.class ?? "").split(/\s+/);
  return (
    "data-recording-block" in attributes ||
    classes.includes("katex") ||
    EXTENSION_HOST_IDS.includes(String(attributes.id))
  );
}

function safeNode(
  node: Fields,
  isStyleClass: IsStyleClass,
  isInStyle = false,
): Fields {
  const safe = pick(node, [
    "id",
    "type",
    "rootId",
    "isSVG",
    "needBlock",
    "isCustom",
    "isShadow",
    "isShadowHost",
    "isStyle",
  ]);
  if (node.type === NODE.document) {
    if (node.compatMode === "BackCompat") safe.compatMode = "BackCompat";
    safe.childNodes = list(node.childNodes).map((child) =>
      safeNode(child, isStyleClass),
    );
  } else if (node.type === NODE.documentType) {
    Object.assign(safe, { name: "html", publicId: "", systemId: "" });
  } else if (node.type === NODE.element) {
    const tagName = String(node.tagName).toLowerCase();
    const isBlocked = isBlockedElement(tagName, node.attributes);
    safe.tagName = tagName;
    safe.attributes = safeAttributes(node.attributes, isStyleClass);
    if (isBlocked) safe.needBlock = true;
    safe.childNodes =
      isBlocked || tagName === "script"
        ? []
        : list(node.childNodes).map((child) =>
            safeNode(child, isStyleClass, tagName === "style"),
          );
  } else {
    // Text, comments and CDATA.
    const text = typeof node.textContent === "string" ? node.textContent : "";
    safe.textContent =
      node.type !== NODE.text
        ? ""
        : isInStyle
          ? hideStyleValues(text)
          : hideText(text);
  }
  return safe;
}

function safeRules(rules: unknown): Fields[] {
  return list(rules).map((rule) => ({
    ...(typeof rule.rule === "string"
      ? { rule: hideStyleValues(rule.rule) }
      : {}),
    ...(Array.isArray(rule.index)
      ? { index: rule.index.map(Number) }
      : pick(rule, ["index"])),
  }));
}

function safePositions(positions: unknown): Fields[] {
  return list(positions).map((position) =>
    pick(position, ["x", "y", "id", "timeOffset"]),
  );
}

function safeIncrement(
  data: Fields,
  isStyleClass: IsStyleClass,
): Fields | null {
  const { source } = data;
  switch (source) {
    case SOURCE.mutation:
      return {
        source,
        ...pick(data, ["isAttachIframe"]),
        texts: list(data.texts).map((text) => ({
          ...pick(text, ["id"]),
          value: typeof text.value === "string" ? hideText(text.value) : null,
        })),
        attributes: list(data.attributes).map((change) => ({
          ...pick(change, ["id"]),
          attributes: safeAttributes(change.attributes, isStyleClass),
        })),
        removes: list(data.removes).map((removed) =>
          pick(removed, ["parentId", "id", "isShadow"]),
        ),
        adds: list(data.adds).map((added) => ({
          ...pick(added, ["parentId", "previousId", "nextId"]),
          node: isFields(added.node) ? safeNode(added.node, isStyleClass) : {},
        })),
      };
    case SOURCE.mouseMove:
    case SOURCE.touchMove:
    case SOURCE.drag:
      return { source, positions: safePositions(data.positions) };
    case SOURCE.mouseInteraction:
      return { source, ...pick(data, ["type", "id", "x", "y", "pointerType"]) };
    case SOURCE.scroll:
      return { source, ...pick(data, ["id", "x", "y"]) };
    case SOURCE.viewportResize:
      return { source, ...pick(data, ["width", "height"]) };
    case SOURCE.input:
      return {
        source,
        ...pick(data, ["id", "isChecked", "userTriggered"]),
        text: typeof data.text === "string" ? hideText(data.text) : "",
      };
    case SOURCE.styleSheetRule:
      return {
        source,
        ...pick(data, ["id", "styleId"]),
        adds: safeRules(data.adds),
        removes: safeRules(data.removes),
      };
    case SOURCE.styleDeclaration: {
      const set = isFields(data.set) ? data.set : null;
      const remove = isFields(data.remove) ? data.remove : null;
      return {
        source,
        ...pick(data, ["id", "styleId"]),
        ...(Array.isArray(data.index) ? { index: data.index.map(Number) } : {}),
        ...(set
          ? {
              set: {
                property: String(set.property),
                value:
                  typeof set.value === "string"
                    ? hideStyleValues(set.value)
                    : null,
              },
            }
          : {}),
        ...(remove ? { remove: { property: String(remove.property) } } : {}),
      };
    }
    case SOURCE.adoptedStyleSheet:
      return {
        source,
        ...pick(data, ["id"]),
        styleIds: Array.isArray(data.styleIds) ? data.styleIds.map(Number) : [],
        ...(Array.isArray(data.styles)
          ? {
              styles: list(data.styles).map((style) => ({
                ...pick(style, ["styleId"]),
                rules: safeRules(style.rules),
              })),
            }
          : {}),
      };
    default:
      return null;
  }
}

/** Null for an event that has no safe form, such as console output or network requests. */
export function toSafeRecordingEvent(
  event: unknown,
  isStyleClass: IsStyleClass,
): Fields | null {
  if (!isFields(event) || !isFields(event.data)) return null;
  const { data, type } = event;
  const base = pick(event, ["type", "timestamp", "delay"]);
  switch (type) {
    case EVENT.full:
      return isFields(data.node)
        ? {
            ...base,
            data: {
              node: safeNode(data.node, isStyleClass),
              initialOffset: isFields(data.initialOffset)
                ? pick(data.initialOffset, ["top", "left"])
                : { top: 0, left: 0 },
            },
          }
        : null;
    case EVENT.incremental: {
      const safe = safeIncrement(data, isStyleClass);
      return safe && { ...base, data: safe };
    }
    case EVENT.meta:
      return {
        ...base,
        data: {
          ...pick(data, ["width", "height"]),
          href: toSafePageUrl(String(data.href)),
        },
      };
    case EVENT.custom: {
      if (typeof data.tag !== "string" || !CUSTOM_EVENTS.has(data.tag))
        return null;
      const href = isFields(data.payload) ? data.payload.href : undefined;
      return {
        ...base,
        data: {
          tag: data.tag,
          payload:
            typeof href === "string" ? { href: toSafePageUrl(href) } : {},
        },
      };
    }
    default:
      return type === 0 || type === 1 ? { ...base, data: {} } : null;
  }
}
