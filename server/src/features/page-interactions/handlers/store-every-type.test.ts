import { uploadTestPdf } from "../../core/tests/test-pdf-upload";
import { createObjectStorageAccess } from "../../core/live/object-storage";
import { MemoryLoggerService } from "@app/common/features/core/services/memory-logger-service";
import { Effect } from "effect";
import { expect, it } from "vitest";
import type { ContentType } from "@app/common/features/page-interactions/types";
import { createTestBackend } from "../../core/tests/api";
import { saveContentEntityFunction } from "./save-content-entity";
import { setupStoredPageSaves, TIMEOUT_MS } from "./test-stored-page-saves";

// These are client items, not provider responses.
const cases = {
  web: {},
  substack: {},
  pdf: {},
  youtube: {},
  youtubeShorts: {},
  youtubeChannel: {},
  twitter: {},
  twitterProfile: {},
  instagramProfile: {},
  linkedinProfile: {},
  linkedinCompany: {},
  substackPublication: {},
  instagram: {},
  tiktok: {},
  rumble: {},
  rumbleChannel: {},
  facebook: {},
  linkedin: {},
  pinterest: {},
  reddit: {},
  subreddit: {},
  book: { isbn_13: ["9780140328721"] },
  audiobook: {},
  chatgpt: {},
  claude: {},
  image: {},
  transcribedMedia: { metadata: { page_url: "https://example.org/recording" } },
  annotation: {
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "My note" }] },
      ],
    },
  },
  selector: { selector_type: "drawing" },
  chatThread: {},
} satisfies Record<ContentType, object | string>;

for (const [type, fields] of Object.entries(cases)) {
  if (typeof fields === "string") continue;
  it.each(["success", "receipt", "access", "fetch", "batch"] as const)(
    `stores the full ${type} request for %s`,
    async (step) => {
      const backend = await createTestBackend();
      const test = await setupStoredPageSaves(backend);
      const user = await test.newUser();
      const target =
        type === "selector" ? (await test.savePage(user)).entity.id : undefined;
      const pdf =
        type === "pdf"
          ? await uploadTestPdf({
              userId: user.id,
              db: test.db,
              objectStorage: createObjectStorageAccess({
                logger: new MemoryLoggerService(),
                fetch,
              }).objectStorage,
              startIngestion: () => {},
            })
          : undefined;
      if (pdf)
        test.services.pdfIngestionRunner.initializePdfSource = pdf.initialize;
      const id = pdf?.fingerprint ?? crypto.randomUUID();
      const data = {
        type,
        external_id: id,
        title: "Client title",
        ...fields,
        ...(type === "substack"
          ? { url: "https://example.substack.com/p/" + id }
          : type === "web"
            ? { url: test.url }
            : {}),
        ...(target ? { target_id: target, id } : {}),
        ...(type === "annotation" || type === "chatThread" ? { id } : {}),
      };
      const pageUrl = "url" in data ? data.url : undefined;
      const input = {
        data,
        skipFetchHydration: true,
        ...(pdf ? { pdfSourceStorage: pdf.sourceStorage } : {}),
      };
      const rows = async () =>
        (
          await backend.db.query(
            "select id,original_payload,fetch_status,last_error_message from content_processing_requests where user_id=$1 and (original_payload->'data'->>'external_id'=$2 or original_payload->'data'->>'url'=$3)",
            [user.id, id, pageUrl],
          )
        ).rows;

      const payload =
        step === "access" || step === "receipt"
          ? { ...input, responseMode: "receipt" }
          : input;
      // The server works out the type and the ID of a page from its address.
      const { data: _data, skipFetchHydration: _skip, ...options } = payload;
      const stored = pageUrl
        ? { ...options, data: { url: pageUrl, title: data.title } }
        : payload;
      if (step === "success" || step === "receipt") {
        const result = await test.run(user, (deps) =>
          saveContentEntityFunction(payload as never, deps),
        );
        const requestId =
          step === "receipt"
            ? (result as unknown as { processingRequestId: string })
                .processingRequestId
            : expect.any(String);
        if (step === "receipt")
          expect(result).toMatchObject({
            ok: true,
            processingRequestId: expect.any(String),
          });
        else expect(result).toMatchObject({ entity: { type } });
        expect(
          (await rows()).map(({ last_error_message: _, ...row }) => row),
        ).toEqual([
          {
            id: requestId,
            original_payload: stored,
            fetch_status: "completed",
          },
        ]);
        return;
      }
      const attempt = test.run(user, (deps) => {
        const sharing = deps.pageInteractionsRuntimeWorkflow.sharing;
        const garden = deps.contentApiWorkflow.memexGardenContent;

        const fetch = garden.execute;
        if (step === "access") {
          const check = sharing.ensurePublicSharedGrantForSaveRequest;
          sharing.ensurePublicSharedGrantForSaveRequest = () => {
            sharing.ensurePublicSharedGrantForSaveRequest = check;
            return Effect.fail(new Error("access stopped"));
          };
        } else garden.execute = () => Effect.fail(new Error("fetch stopped"));
        return saveContentEntityFunction(
          (step === "batch" ? { items: [payload] } : payload) as never,
          deps,
        ).finally(() => {
          garden.execute = fetch;
        });
      });
      if (step === "access")
        await expect(attempt).resolves.toMatchObject({ ok: true });
      else if (step === "batch")
        await expect(attempt).resolves.toMatchObject({
          results: [
            {
              ok: false,
              error: "fetch stopped",
              processingRequestId: expect.any(String),
            },
          ],
        });
      else await expect(attempt).rejects.toThrow("fetch stopped");

      expect(await rows()).toEqual([
        {
          id: expect.any(String),
          original_payload: stored,
          fetch_status: "failed",
          last_error_message: expect.stringContaining(
            (step === "batch" ? "fetch" : step) + " stopped",
          ),
        },
      ]);
      const [failed] = await rows();
      const saved = await test.retryRequest(user, failed.id);
      expect(saved.entity.type).toBe(type);
      expect(
        (await rows()).map(({ last_error_message: _, ...row }) => row),
      ).toEqual([
        { id: failed.id, original_payload: stored, fetch_status: "completed" },
      ]);
    },
    TIMEOUT_MS,
  );
}
