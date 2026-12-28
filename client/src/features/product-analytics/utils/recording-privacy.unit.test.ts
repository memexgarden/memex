import { describe, expect, test } from "vitest";
import {
  hideAttribute,
  hideStyleValues,
  hideText,
  toSafeRecordingEvent,
} from "./recording-privacy";

const SECRET = "Sekret";
const isStyleClass = (name: string) => ["card", "flex"].includes(name);

describe("text", () => {
  test("shows one of three lengths, never the letters or the word lengths", () => {
    expect(hideText("Hi")).toBe(hideText("A note of 24 characters!"));
    expect(hideText("x".repeat(130))).toBe(hideText("x".repeat(90_000)));
    expect(hideText("  \n ")).toBe(" ");
  });
});

describe("styles", () => {
  test.each([
    [
      `background: url("https://x.example/${SECRET}.png") red`,
      "background: none red",
    ],
    [
      `background: url(https://x.example/${SECRET}\\).png) red`,
      "background: none red",
    ],
    [`background: url( 'a"${SECRET}' )`, "background: none"],
    [`content: "${SECRET}"; color: red`, 'content: ""; color: red'],
    [`content: "a\\"${SECRET}"; color: red`, 'content: ""; color: red'],
    [`content: "${SECRET}`, 'content: ""'],
    [`/* ${SECRET} */ a { color: red }`, " a { color: red }"],
    [
      `a[title="${SECRET} ${SECRET}"] { color: red }`,
      'a[title=""] { color: red }',
    ],
    [
      `[data-state="open"] { color: red }`,
      '[data-state="open"] { color: red }',
    ],
  ])("%s", (css, shown) => {
    expect(hideStyleValues(css)).toBe(shown);
  });
});

test.each([
  "title",
  "alt",
  "href",
  "src",
  "aria-label",
  "value",
  "placeholder",
  "id",
  "data-url",
  "srcset",
  "rr_dataURL",
  "rr_src",
  "content",
  "class",
  "rel",
  "unknown",
])("drops the attribute %s", (name) => {
  expect(hideAttribute(name, SECRET, isStyleClass)).toBe("");
});

test.each([
  [`card ${SECRET}  flex`, "card flex"],
  [`language-${SECRET}`, ""],
  // Everything after the fence is the language.
  [`card language-my flex ${SECRET}`, "card"],
])("keeps only class names of a style sheet: %s", (value, shown) => {
  expect(hideAttribute("class", value, isStyleClass)).toBe(shown);
});

describe("recorded events", () => {
  test("drops event types and sources that it does not know", () => {
    const at = { timestamp: 1 };
    for (const event of [
      null,
      { type: 6, data: { plugin: "rrweb/console@1", payload: SECRET }, ...at },
      { type: 5, data: { tag: SECRET, payload: {} }, ...at },
      { type: 3, data: { source: 11, payload: [SECRET] }, ...at },
      { type: 3, data: { source: 9, commands: [SECRET] }, ...at },
      { type: 3, data: { source: 99, text: SECRET }, ...at },
      { type: 42, data: { text: SECRET }, ...at },
    ])
      expect(toSafeRecordingEvent(event, isStyleClass)).toBeNull();
  });

  test("drops fields that a new recorder version could add", () => {
    const node = {
      type: 2,
      id: 1,
      tagName: "div",
      newField: SECRET,
      attributes: { class: "card", title: SECRET, newAttribute: SECRET },
      childNodes: [
        { type: 3, id: 2, textContent: SECRET, newField: SECRET },
        { type: 5, id: 3, textContent: SECRET },
        { type: 4, id: 4, textContent: SECRET },
        {
          type: 2,
          id: 5,
          tagName: "img",
          attributes: { src: SECRET, rr_dataURL: SECRET, rr_width: "10px" },
          childNodes: [{ type: 3, id: 6, textContent: SECRET }],
        },
        {
          type: 2,
          id: 7,
          tagName: "span",
          attributes: { class: "katex" },
          childNodes: [
            {
              type: 2,
              id: 8,
              tagName: "span",
              attributes: { style: `color:${SECRET}` },
              childNodes: [],
            },
          ],
        },
        {
          type: 2,
          id: 9,
          tagName: "div",
          attributes: { id: "memex-in-page-ui-host" },
          childNodes: [
            {
              type: 2,
              id: 10,
              tagName: "button",
              attributes: { class: "extension" },
              childNodes: [],
            },
          ],
        },
      ],
    };
    const events = [
      { type: 2, timestamp: 1, extra: SECRET, data: { node, extra: SECRET } },
      {
        type: 3,
        timestamp: 1,
        data: {
          source: 0,
          extra: SECRET,
          texts: [{ id: 2, value: SECRET, extra: SECRET }],
          attributes: [
            {
              id: 1,
              attributes: { title: SECRET, style: { "--a": `"${SECRET}"` } },
            },
          ],
          removes: [{ id: 1, parentId: 2, extra: SECRET }],
          adds: [{ parentId: 1, nextId: null, node, extra: SECRET }],
        },
      },
      {
        type: 3,
        timestamp: 1,
        data: { source: 5, id: 1, text: SECRET, value: SECRET },
      },
      {
        type: 4,
        timestamp: 1,
        data: {
          href: `https://m.example/${SECRET}?q=${SECRET}`,
          title: SECRET,
        },
      },
      {
        type: 5,
        timestamp: 1,
        data: {
          tag: "$pageview",
          payload: { href: `https://m.example/read/${SECRET}`, title: SECRET },
        },
      },
    ];
    for (const event of events) {
      const safe = toSafeRecordingEvent(event, isStyleClass);
      expect(safe).not.toBeNull();
      expect(JSON.stringify(safe)).not.toContain(SECRET);
    }
    const page = toSafeRecordingEvent(events[0], isStyleClass);
    expect(JSON.stringify(page)).not.toContain("button");
    expect(page).toMatchObject({
      type: 2,
      data: { node: { tagName: "div", attributes: { class: "card" } } },
    });
  });
});
