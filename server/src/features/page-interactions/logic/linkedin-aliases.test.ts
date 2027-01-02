import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { expect, test, vi } from "vitest";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { extractLinkedInPostSaveDataFromHtml } from "../../linkedIn/handlers/get-linkedin-post-data";
import {
  LINKEDIN_SHAWN_CHAUHAN_NO_QUOTE_POST_URL as url,
  loadLinkedInShawnChauhanNoQuoteHtmlFixture,
} from "../../linkedIn/testing/fixtures";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import { markContentProcessingStageCompleted } from "../../content-processing/utils/processing-requests";
import {
  saveContentEntity,
  saveContentEntityFunction,
} from "./save-content-entity-logic";
import { useSaveContentDatabase } from "./test-save-content-database";
const content = useSaveContentDatabase();
const other =
  "https://www.linkedin.com/feed/update/urn:li:activity:7475148172953157632/";
const externalId = getContentIdForUrl(other);
test("one fetch for two addresses and a library lookup on the second", async () => {
  const fetch = vi.fn(async () =>
    extractLinkedInPostSaveDataFromHtml({
      url,
      html: loadLinkedInShawnChauhanNoQuoteHtmlFixture(),
    }),
  );
  const backend = content.createBackend({
    respond: { "social.getLinkedInPostSaveData": fetch },
  });
  const save = (data: object) =>
    saveContentEntity(
      { data, skipEnrichmentScheduling: true } as never,
      backend.deps,
    );
  await save({
    type: "linkedin",
    url,
    aliasKeys: ["linkedin:activity:7474903468013703168"],
    canonical_url:
      "https://www.linkedin.com/feed/update/urn:li:activity:7474903468013703168/",
  });
  await save({ type: "linkedin", url: other });
  expect(fetch).toHaveBeenCalledTimes(1);
  const posts = (await content.readContent()).filter(
    (row) => row.type === "linkedin",
  );
  expect(posts).toHaveLength(1);
  const copies = await Effect.runPromise(
    backend.deps.storage.search.listLibraryCopies({
      userId: content.userId,
      types: ["linkedin"],
      externalId,
    }),
  );
  expect(copies.map((row) => row.id)).toEqual([posts[0]!.id]);
  const stranger = await content.createUser();
  expect(
    await Effect.runPromise(
      backend.deps.storage.search.listLibraryCopies({
        userId: stranger,
        types: ["linkedin"],
        externalId,
      }),
    ),
  ).toEqual([]);
  expect(
    await backend.deps.storage.pageInteractions.getContentEntityByExternalId(
      "linkedIn:urn:li:activity:7474903468013703168",
      content.userId,
    ),
  ).toBeNull();
});
test("rejects private targets and never moves a key to another item", async () => {
  const privateId = await content.addContent({
    type: "web",
    owner: await content.createUser(),
  });
  const insert = (id: string) =>
    content.query(
      "insert into public.content_identity_aliases(alias_key,content_id,alias_source) values ('linkedin:activity:7475148172953157632',$1,'linkedin-post')",
      [id],
    );
  await expect(insert(privateId)).rejects.toThrow(/shared item/);
  const first = await content.addContent({ type: "linkedin", externalId });
  const second = await content.addContent({
    type: "linkedin",
    externalId: "linkedIn:urn:li:activity:7474903468013703168",
  });
  await insert(first);
  const { deps } = content.createBackend();
  await Effect.runPromise(
    deps.storage.pageInteractions.recordPostAliases(second, [
      "linkedin:activity:7475148172953157632",
    ]),
  );
  expect(
    await content.query(
      "select content_id from public.content_identity_aliases",
    ),
  ).toEqual([{ content_id: first }]);
  await expect(
    content.query("update public.content_identity_aliases set content_id=$1", [
      second,
    ]),
  ).rejects.toThrow(/reassign/);
});
test("copies books and backfills shared addresses twice with the same winner", async () => {
  const book = await content.addContent({ type: "book" });
  await content.query(
    "insert into public.book_identity_aliases(alias_key,book_content_id,alias_source) values('isbn:9780142437247',$1,'isbn')",
    [book],
  );
  await content.query("delete from public.content_identity_aliases");
  const first = await content.addContent({
    type: "linkedin",
    externalId,
    metadata: { url },
  });
  await content.addContent({
    type: "linkedin",
    externalId: "linkedIn:" + url,
    metadata: { canonical_url: other },
  });
  const migration = readFileSync(
    new URL(
      "../../../../database/migrations/m20270101125812311_6b27489c2e1d4ddbba8cbcf30c4d9f2b_content_identity_aliases.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const statements = migration
    .slice(
      migration.indexOf("-- Copy existing aliases"),
      migration.indexOf("create function memex.check_content_alias"),
    )
    .split(";")
    .filter((s) => s.trim());
  for (let i = 0; i < 2; i++) {
    for (const statement of statements) await content.query(statement);
    expect(
      await content.query(
        "select alias_key,content_id from public.content_identity_aliases order by alias_key",
      ),
    ).toEqual([
      { alias_key: "isbn:9780142437247", content_id: book },
      { alias_key: "linkedin:activity:7475148172953157632", content_id: first },
      { alias_key: "linkedin:share:7475148172114284544", content_id: first },
    ]);
  }
});

test("an alias write failure leaves a completed request and its saved post", async () => {
  const backend = content.createBackend({
    respond: {
      "workflow.contentProcessing.markContentProcessingStageCompleted":
        markContentProcessingStageCompleted as never,
      "social.getLinkedInPostSaveData": async () =>
        extractLinkedInPostSaveDataFromHtml({
          url,
          html: loadLinkedInShawnChauhanNoQuoteHtmlFixture(),
        }),
    },
  });
  await content.query(
    "alter table public.content_identity_aliases add constraint reject_alias check(false)",
  );
  try {
    await withExpectedConsoleCalls({
      expectations: [{ method: "error", messageIncludes: "reject_alias" }],
      run: () =>
        saveContentEntityFunction(
          {
            data: { type: "linkedin", external_id: getContentIdForUrl(url) },
            skipEnrichmentScheduling: true,
          },
          backend.deps,
        ),
    });
    expect(backend.inputsOf("services.logger.error")).toEqual([
      ["Could not store LinkedIn aliases", { error: expect.anything() }],
    ]);
    const [post] = await content.readLibrary();
    expect(post?.content_id).toBeTruthy();
    expect(
      await content.query(
        "select fetch_status from public.content_processing_requests where content_entity_id=$1",
        [post!.content_id],
      ),
    ).toEqual([{ fetch_status: "completed" }]);
    expect(
      await content.query(
        "select alias_key from public.content_identity_aliases",
      ),
    ).toEqual([]);
  } finally {
    await content.query(
      "alter table public.content_identity_aliases drop constraint reject_alias",
    );
  }
});
