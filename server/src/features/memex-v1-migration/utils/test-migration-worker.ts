import { Effect } from "effect";
import { vi } from "vitest";
import { createTestWorkOwnership } from "../../core/tests/test-work-ownership";
import { TestMigrationBackend } from "./test-migration-backend";

export const TEST_USER_ID = "3bc8aa7e-34fd-447f-8379-c135fb88c07b";
/** The IDs that the ID policy gives the pages of the fixture library. */
export const WEB_CONTENT_ID = "ed7e86b9-2367-52c3-9977-68be8800daa0";
export const VIDEO_CONTENT_ID = "c3ca2408-49d6-5bdb-a32f-978c22142dec";
export const PDF_CONTENT_ID = "19d0f8ca-b4d2-5da4-96c7-0d58d43cf038";
const CREATED_AT = 1_700_000_000_000;
const VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const PDF_FINGERPRINT = "a".repeat(32);
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** A V1 library: a page, a video, a stored PDF, and records without a target. */
export function addLibraryDocuments(backend: TestMigrationBackend): void {
  const addPage = (id: string, url: string, title: string, age: number) => {
    backend.addDocument("personalContentMetadata", id, {
      canonicalUrl: url,
      title,
      createdWhen: CREATED_AT + age,
    });
    backend.addDocument("personalContentLocator", `locator-${id}`, {
      personalContentMetadata: id,
      location: url,
      primary: true,
      locationType: "remote",
      locationScheme: "normalized-url-v1",
    });
  };
  addPage("web", "https://memex.garden/", "Memex", 0);
  addPage("video", VIDEO_URL, "Video", 100_000);
  addPage("web-again", "https://memex.garden/", "Memex later", 200_000);
  backend.addDocument("personalContentMetadata", "pdf", {
    title: "Paper",
    createdWhen: CREATED_AT + 300_000,
  });
  backend.addDocument("personalContentLocator", "locator-pdf", {
    personalContentMetadata: "pdf",
    format: "pdf",
    fingerprint: PDF_FINGERPRINT,
    location: "upload-1",
    locationScheme: "upload-storage-v1",
    originalLocation: "file:///paper.pdf",
  });
  backend.addDocument("personalContentMetadata", "no-url", {
    createdWhen: CREATED_AT,
  });

  backend.addDocument("personalTag", "tag", {
    name: "Research",
    createdWhen: CREATED_AT,
  });
  backend.addDocument("personalTag", "tag-without-name", {
    createdWhen: CREATED_AT,
  });
  // V1 keeps a tag and a list with the same name apart. V2 has one tag.
  backend.addDocument("personalList", "same-name", {
    name: "research",
    createdWhen: CREATED_AT,
  });
  backend.addDocument("personalList", "reading", {
    name: "Reading",
    createdWhen: CREATED_AT,
  });
  for (const [index, personalContentMetadata] of ["video", "gone"].entries())
    backend.addDocument("personalListEntry", `entry-${index}`, {
      personalContentMetadata,
      personalList: "reading",
    });
  for (const [index, [personalTag, collection, objectId]] of [
    ["tag", "personalAnnotation", "highlight"],
    ["tag", "personalAnnotation", "empty"],
    ["tag", "personalContentMetadata", "web"],
    ["tag", "personalContentMetadata", "no-url"],
    ["gone", "personalContentMetadata", "web"],
  ].entries())
    backend.addDocument("personalTagConnection", `connection-${index}`, {
      personalTag,
      collection,
      objectId,
    });
  for (const personalAnnotation of ["screenshot", "empty"])
    backend.addDocument("personalAnnotationListEntry", personalAnnotation, {
      personalAnnotation,
      personalList: "same-name",
    });

  const annotations: Array<[id: string, page: string, comment: string]> = [
    ["highlight", "web", "<p>Note</p>"],
    [
      "screenshot",
      "video",
      `<p>Shot</p><p><a href="${VIDEO_URL}&t=42">0:42</a><img src="imagePng"></p>`,
    ],
    ["drawing", "video", '<p>Drawing</p><img src="imageSvg">'],
    ["broken-image", "web", '<p>Broken</p><img src="imageMissing">'],
    ["empty", "web", "<p> </p>"],
    ["orphan", "gone", "<p>Lost</p>"],
  ];
  for (const [id, personalContentMetadata, comment] of annotations)
    backend.addDocument("personalAnnotation", id, {
      personalContentMetadata,
      comment,
      ...(id === "highlight" ? { body: "<p>Highlight</p>" } : {}),
      createdWhen: CREATED_AT,
    });
  backend.addDocument("personalAnnotationSelector", "selector", {
    personalAnnotation: "highlight",
    selector: JSON.stringify({
      quote: "Highlight",
      descriptor: {
        strategy: "hyp-anchoring",
        content: [
          {
            type: "TextQuoteSelector",
            exact: "Highlight",
            prefix: "before",
            suffix: "after",
          },
          { type: "TextPositionSelector", start: 1, end: 10 },
        ],
      },
    }),
  });
  backend.addDocument("personalAnnotationSelector", "selector-empty", {
    personalAnnotation: "empty",
    selector: "not JSON",
  });
}

/** Answers V1 and the outside services that the collection calls. */
function addProviderRoutes({ routes }: TestMigrationBackend): void {
  routes.set(
    "https://us-central1-worldbrain-1057.cloudfunctions.net/pdfUploads-requestDownload",
    () => ({ body: JSON.stringify({ result: { token: "download" } }) }),
  );
}

/**
 * Logs that the tests expect. The first ones come from the save pipeline: the
 * fixture has no provider for transcripts, summaries and search indexing,
 * which the worker does not own.
 */
const EXPECTED_LOGS = [
  "Error fetching transcript",
  "Failed to summarize text for indexing",
  "Failed to generate default summary",
  "Internal function invocation failed",
  "background task failed",
  "Auto-tagging failed without blocking",
  "enrich-content invocation failed",
  "Failed to analyze YouTube screenshot",
];

/** Another log still fails the test. */
function hideExpectedLogs(): void {
  for (const method of ["error", "warn"] as const) {
    const original = console[method];
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      const message = args.map(String).join(" ");
      if (!EXPECTED_LOGS.some((log) => message.includes(log)))
        original(...args);
    });
  }
}

/** Waits for the saves that go on after the worker returns. */
async function waitForQuietBackend(
  backend: TestMigrationBackend,
): Promise<void> {
  for (let quiet = 0, seen = -1; quiet < 2;) {
    quiet = seen === backend.requests.length ? quiet + 1 : 0;
    seen = backend.requests.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

let activeBackend: TestMigrationBackend | undefined;

/**
 * Ends the saves of the last worker. The fake fetch stays, so that a late
 * retry of the save pipeline can never reach the network.
 */
export async function stopTestMigrationWorker(): Promise<void> {
  if (activeBackend) await waitForQuietBackend(activeBackend);
  activeBackend = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
}

/** A V1 without documents, and the options of the worker that reads it. */
export function createTestMigration() {
  hideExpectedLogs();
  const backend = new TestMigrationBackend();
  activeBackend = backend;
  const fetch: typeof globalThis.fetch = (input, init) =>
    backend.transport(input, init);
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal(Symbol.for("memex.workOwnership"), createTestWorkOwnership());
  addProviderRoutes(backend);
  const workerOptions = {
    pdfSourceStorageBucket: "pdf-assets",
    serviceAccountJson: backend.serviceAccountJson,
    v1FirebaseApiKey: "firebase",
    v1PdfStorageWorkerUrl: "https://pdf.test/",
    backendSentry: {
      captureException() {},
      captureExceptionAndFlush: () => Effect.succeed(true),
    },
  };
  return { backend, workerOptions };
}
