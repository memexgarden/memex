import {
  CREATED_AT,
  type setUpV1Import,
  V1_IMAGES_URL,
} from "./test-v1-import";

type V1ImportApp = Awaited<ReturnType<typeof setUpV1Import>>;

/** A highlight of the example library: `landing-demo-web-highlights.sql`. */
const QUOTE = "Allen Ginsberg’s famous poem on Moloch:";
const NOTE =
  "Look for other ways writers turn an abstract problem into a character.";

/** Two tagged pages, an empty collection, and two notes on the first page. */
export function addLibrary(
  app: Pick<V1ImportApp, "addPage" | "addTo" | "backend">,
) {
  const urls = [app.addPage("moloch"), app.addPage("romanesque", 1000)];
  app.backend.addDocument("personalTag", "culture", {
    name: "culture",
    createdWhen: CREATED_AT,
  });
  // V1 keeps a tag and a list with the same name apart. V2 has one tag.
  for (const [id, name] of [
    ["culture-list", "Culture"],
    ["empty-list", "marketing"],
  ] as const) {
    app.backend.addDocument("personalList", id, {
      name,
      createdWhen: CREATED_AT,
    });
  }
  app.addTo("personalContentMetadata", "moloch", "culture");
  app.addTo("personalAnnotation", "note", "culture");
  app.backend.addDocument("personalListEntry", "romanesque-entry", {
    personalContentMetadata: "romanesque",
    personalList: "culture-list",
  });
  const note = (id: string, comment: string) =>
    app.backend.addDocument("personalAnnotation", id, {
      personalContentMetadata: "moloch",
      comment,
      ...(id === "note" ? { body: `<p>${QUOTE}</p>` } : {}),
      createdWhen: CREATED_AT,
    });
  note("note", `<p>${NOTE}</p>`);
  note("photo-note", `<p>${NOTE}</p><img src="photo"><img src="lost">`);
  app.backend.routes.set(`${V1_IMAGES_URL}?id=lost`, () => ({ status: 404 }));
  app.backend.addDocument("personalAnnotationSelector", "selector", {
    personalAnnotation: "note",
    selector: JSON.stringify({
      quote: QUOTE,
      descriptor: {
        strategy: "hyp-anchoring",
        content: [
          { type: "TextQuoteSelector", exact: QUOTE },
          { type: "TextPositionSelector", start: 1, end: 1 + QUOTE.length },
        ],
      },
    }),
  });
  return urls;
}
