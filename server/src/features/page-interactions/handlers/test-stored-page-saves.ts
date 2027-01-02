/**
 * The setup of the tests that save a page or its note again. The hosted save
 * handler runs in the process of the test on the real backend, because the
 * server of the test stack is self-hosted and does not judge the pages it gets.
 * Only the web and the AI page check are replaced, and both count their calls.
 *
 * The pages are captures in the seed of the landing library.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { Effect } from "effect";
import { runBoundaryEffect } from "../../core/utils/boundary-effect";
import { expect, onTestFinished } from "vitest";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import { pointBackendCodeAtNamespace } from "../../auto-tagging/testing/test-ai-prompt-rules";
import { runFunctionHandler } from "../../core/handlers/handler-effect";
import type { FunctionHandlerDeps } from "../../core/handlers/types";
import { createStageOperations } from "../../core/live/content-processing-stages";
import { setupDatabaseDeps } from "../../core/live/setup-deps";
import { withInProcessContentQueue } from "../../core/live/test-in-process-content-queue";
import type { TestBackend, TestUser } from "../../core/tests/api";
import { createTestBackendServices } from "../../core/tests/test-services";
import { TypeSafeService } from "../../typesafe/services/type-safe-service";
import { saveContentEntity } from "../logic/save-content-entity-logic";
import { WebFetchFailedError } from "../types";
import {
  saveContentEntityFunction,
  saveContentEntityOptions,
} from "./save-content-entity";

export const TIMEOUT_MS = 90_000;
const CREDITS = 10_000_000;
const readCapture = (contentEntityId: string) => {
  const folder = new URL(
    `../../../../database/seed/object-storage/content-bodies/${contentEntityId}/html/`,
    import.meta.url,
  );
  return readFileSync(new URL(readdirSync(folder)[0]!, folder), "utf8");
};
export const PAGE_HTML = readCapture("7154ecde-adbd-5a3b-8c92-4a58d08eb4f3");
/** Another page of the seed, for a browser that shows another text. */
export const OTHER_HTML = readCapture("79ef60ad-b4f4-551d-8397-ec70752188aa");
export const TITLE = "Romanesque art - Wikipedia";
/** The capture has no metadata. With this tag of the page, the copy is shared. */
export const SITE_HTML = PAGE_HTML.replace(
  "</head>",
  `<meta property="og:title" content="${TITLE}"></head>`,
);
export const NOTE_TEXT =
  "The preceding period is known as the Pre-Romanesque period.";

/** `unchecked`: the site answers, but the page check of the server does not. */
type Site = keyof typeof SITE_STATUS;
const SITE_STATUS = {
  online: 200,
  offline: 200,
  forbidden: 403,
  missing: 404,
  unchecked: 200,
  unconfigured: 200,
};
type SavedEntity = {
  id: string;
  type: string;
  public_web_scope?: string;
  tag_ids?: string[];
};

export async function setupStoredPageSaves(backend: TestBackend) {
  onTestFinished(() => backend.close());
  pointBackendCodeAtNamespace(backend);
  // Each test has its own address, because public copies belong to everyone.
  const url = `https://en.wikipedia.org/wiki/Romanesque_art?test=${randomUUID()}`;
  const web = {
    site: "online" as Site,
    html: SITE_HTML,
    downloads: 0,
    scrapes: 0,
    checks: 0,
    /** Runs before the site answers, so that a test can keep it waiting. */
    beforeAnswer: async () => {},
  };
  const services = createTestBackendServices();
  const request = () =>
    new Request("https://memex.test/function", { method: "POST" });
  const queued: FunctionHandlerDeps["services"] = withInProcessContentQueue(
    {
      ...services,
      pageInteractions: Object.assign(
        Object.create(
          services.pageInteractions,
        ) as typeof services.pageInteractions,
        {
          fetchPublicUrlResponse: () =>
            Effect.gen(function* () {
              web.downloads += 1;
              yield* Effect.promise(() => web.beforeAnswer());
              if (web.site === "offline") {
                return yield* Effect.fail(
                  new WebFetchFailedError("fetch failed", undefined, "origin", {
                    reasonCode: "transport_error",
                  }),
                );
              }
              const response = new Response(web.html, {
                status: SITE_STATUS[web.site],
                headers: { "content-type": "text/html; charset=utf-8" },
              });
              Object.defineProperty(response, "url", { value: url });
              return {
                response,
                bytes: new TextEncoder().encode(web.html),
              };
            }),
          fetchFirecrawlWebContentEffect: () =>
            Effect.suspend(() => {
              web.scrapes += 1;
              return Effect.fail(new WebFetchFailedError("No page"));
            }),
          fetchFeedCandidate: () => Effect.fail(new Error("No feed")),
        },
      ),
      typeSafe: {
        hasApiKey: () => web.site !== "unconfigured",
        evaluate: (input: Parameters<typeof services.typeSafe.evaluate>[0]) =>
          Effect.gen(function* () {
            if (web.site === "unconfigured") {
              return yield* new TypeSafeService({ apiKey: "" }).evaluate(input);
            }
            const { questions } = input;
            web.checks += 1;
            if (web.site === "unchecked") {
              return yield* Effect.fail(new Error("No answer"));
            }
            const isComparison = "comparison" in questions;
            return {
              model: "test",
              answers: {
                [isComparison ? "comparison" : "content"]: {
                  type: "choice",
                  choice: isComparison ? "same_page_complete" : "usable",
                },
              },
              usage: { input_tokens: 0, output_tokens: 0 },
            };
          }),
      } as unknown as typeof services.typeSafe,
    },
    (item) => ({
      ...setupDatabaseDeps({ services: item.services }),
      userId: item.userId,
      isServiceRequest: true,
      request: request(),
      getApiUrl: () => backend.stack.apiUrl,
    }),
  );
  const context = setupDatabaseDeps({ services: queued });

  const newUser = async () => {
    const user = await backend.createUser();
    const granted = await backend.serviceClient.rpc(
      "memex_patch_user_entitlements",
      {
        p_user_id: user.id,
        p_set_usage_balance_payg_micros: CREDITS,
        p_set_usage_balance_subscription_micros: 0,
      },
    );
    expect(granted.error).toBeNull();
    return user;
  };
  const run = <T>(
    user: TestUser,
    work: (deps: FunctionHandlerDeps) => Promise<unknown>,
  ) =>
    withExpectedConsoleCalls({
      // The follow-up work has no AI provider here.
      expectations: [
        { method: "warn", messageMatches: /./, minCalls: 0 },
        { method: "error", messageMatches: /./, minCalls: 0 },
      ],
      run: async () => {
        const tasks: Promise<unknown>[] = [];
        const answer = await work({
          ...context,
          userId: user.id,
          backgroundTaskTracker: {
            track: ({ promise }) => void tasks.push(promise),
          },
          request: request(),
        } as FunctionHandlerDeps);
        while (tasks.length) await Promise.allSettled(tasks.splice(0));
        return answer as T;
      },
    });
  const save = (user: TestUser, input: object) =>
    run<{ entity: SavedEntity; isNew: boolean }>(user, (deps) =>
      runFunctionHandler({
        handler: saveContentEntityFunction as never,
        options: saveContentEntityOptions,
        input: input as never,
        deps,
      }),
    );
  /** The save of an article that a post links to. It accepts a shared page. */
  const saveLinkedArticle = (user: TestUser) =>
    saveInternally(user, { requireSharedWebPage: true });
  /** A save that the server makes after its access check. */
  const saveInternally = (user: TestUser, options: object) =>
    run<{ entity: SavedEntity }>(user, (deps) =>
      saveContentEntity({ data: { type: "web", url }, ...options }, deps, {
        isAuthorized: true,
      }),
    );
  const savePage = (user: TestUser, data: object = {}) =>
    save(user, { data: { type: "web", url, ...data } });
  /** The save by address, as the API and the import of links send it. */
  const saveUrl = (user: TestUser, options: object = {}, data: object = {}) =>
    save(user, { data: { url, ...data }, ...options });
  /** The save of the extension: the receipt comes while the save still runs. */
  const saveForReceipt = (user: TestUser, input: object) => {
    const receipt = Promise.withResolvers<unknown>();
    const finished = run(user, async (deps) => {
      const answer = runFunctionHandler({
        handler: saveContentEntityFunction as never,
        options: saveContentEntityOptions,
        input: { ...input, responseMode: "receipt" } as never,
        deps,
      });
      receipt.resolve(answer);
      return answer;
    });
    return { receipt: receipt.promise, finished };
  };
  const savePageForReceipt = (user: TestUser) =>
    saveForReceipt(user, { data: { type: "web", url } });
  /** A note as the app sends it, with the page that it belongs to. */
  const saveNote = (user: TestUser, pageId: string, page: object = {}) => {
    const id = randomUUID();
    return save(user, {
      data: {
        id,
        type: "annotation",
        text: NOTE_TEXT,
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: NOTE_TEXT }] },
          ],
        },
        tag_ids: [],
      },
      relatedContentIds: [pageId],
      unsavedReferences: [
        {
          clientReferenceId: pageId,
          skipFetchHydration: true,
          entity: { id: pageId, type: "web", url, title: TITLE, ...page },
        },
      ],
      skipEnrichmentScheduling: true,
    });
  };
  /** The web calls of the work, as [downloads, scrapes, AI checks]. */
  const callsOf = async <T>(work: () => Promise<T>) => {
    const { downloads, scrapes, checks } = web;
    const result = await work();
    return {
      result,
      calls: [
        web.downloads - downloads,
        web.scrapes - scrapes,
        web.checks - checks,
      ],
    };
  };
  const rows = async (sql: string, values: unknown[]) =>
    (await backend.db.query(sql, values)).rows;
  const library = (user: TestUser) =>
    rows(
      `select entry.content_id, entry.created_at, content.type,
              content.user_id as owner,
              content.metadata->>'public_web_scope' as scope,
              content.metadata->'public_web_detection_evidence' as evidence,
              content.metadata->'html_ref' as html,
              content.metadata->'published_at' as published_at
         from public.user_content_entities entry
         join public.content_entities content on content.id = entry.content_id
        where entry.user_id = $1 and content.type = 'web'
        order by entry.content_id`,
      [user.id],
    );
  const pagesOfNote = async (noteId: string) =>
    (
      await rows(
        `select content.id from public.content_entities_relationships link
           join public.content_entities content
             on content.id in (link.source_id, link.target_id)
          where $1 in (link.source_id, link.target_id)
            and content.type = 'web'`,
        [noteId],
      )
    ).map((row) => row.id);
  const noteContent = async (noteId: string) =>
    (
      await rows(
        `select metadata->'content' as content
           from public.content_entities where id = $1`,
        [noteId],
      )
    )[0].content;
  const credits = async (user: TestUser) =>
    (
      await rows(
        `select (entitlements->>'usageBalancePaygMicros')::float8 as credits
           from public.user_profiles where id = $1`,
        [user.id],
      )
    )[0].credits;
  /** A copy that only this person has: the site refuses, the browser has it. */
  const savePersonalPage = async (user: TestUser, html = PAGE_HTML) => {
    const { site } = web;
    web.site = "forbidden";
    const saved = await savePage(user, { title: TITLE, html });
    web.site = site;
    return saved;
  };
  /** The save requests that failed, a note before its page. */
  const failedRequests = (user: TestUser) =>
    rows(
      `select id, original_payload->'data'->>'type' as type
         from public.content_processing_requests
        where user_id = $1 and source = 'save-content-entity'
          and overall_status = 'failed' and last_error_stage = 'fetch'
        order by type`,
      [user.id],
    );
  const requestOf = async (requestId: string) =>
    (
      await rows(
        `select fetch_status, content_entity_id,
                (result_payload->'asyncProcessing'->>'forced')::boolean
                  as is_forced
           from public.content_processing_requests where id = $1`,
        [requestId],
      )
    )[0];
  /** What the app sends when the person retries a failed save. */
  const retryRequest = (user: TestUser, processingRequestId: string) =>
    save(user, {
      action: "retryFailedSaveContentProcessingRequest",
      processingRequestId,
    });
  /** Loses the stored text of a page, as a lost object in the storage does. */
  const loseStoredText = async (contentEntityId: string) => {
    const changed = await rows(
      `update public.content_entities
          set metadata = jsonb_set(metadata, '{html_ref,path}', '"lost.html"')
        where id = $1 returning id`,
      [contentEntityId],
    );
    expect(changed).toHaveLength(1);
  };
  return {
    web,
    db: context.db,
    services: queued,
    run,
    save,
    url,
    async resumeNote(user: TestUser, input: object) {
      const id = randomUUID();
      await rows(
        "insert into public.content_processing_requests(id,user_id,original_payload) values($1,$2,$3)",
        [id, user.id, JSON.stringify(input)],
      );
      // Recovery has only the row that the previous process left behind.
      await run(user, async (deps) => {
        const row = await deps.storage.contentProcessing.loadRequest(id);
        if (!row) throw new Error("The note request is missing");
        await runBoundaryEffect(
          createStageOperations(deps).resumeStage(row, "fetch"),
        );
      });
      return requestOf(id);
    },
    contentProcessing: context.storage.contentProcessing,
    newUser,
    saveForReceipt,
    failedRequests,
    requestOf,
    retryRequest,
    savePage,
    saveUrl,
    savePageForReceipt,
    saveLinkedArticle,
    saveInternally,
    loseStoredText,
    savePersonalPage,
    saveNote,
    callsOf,
    library,
    pagesOfNote,
    noteContent,
    credits,
  };
}

/** No download, no scrape and no AI check. */
export const NO_CALLS = [0, 0, 0];
