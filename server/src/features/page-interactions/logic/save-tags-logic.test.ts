import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, onTestFinished, test } from "vitest";
import { withExpectedConsoleCalls } from "@app/common/features/core/utils/expected-console";
import { openIsolatedDatabase } from "../../core/tests/isolated-database";
import { PageInteractionsStorage } from "@app/common/features/page-interactions/storage/page-interactions-storage";
import { SaveTagsLogic } from "./save-tags-logic";

// The limit of Node.js for the headers of a request, which hold its address.
const MAX_URL_LENGTH = 16_384;

async function setup(tagCount: number) {
  const database = await openIsolatedDatabase({
    maxUrlLength: MAX_URL_LENGTH,
  });
  onTestFinished(() => database.close());
  const userId = await database.createUser();
  const tagIds = Array.from({ length: tagCount }, () => randomUUID());
  await database.query(
    `insert into public.user_tags (id, user_id, name)
     select id, $2, 'Tag ' || id from unnest($1::uuid[]) as id`,
    [tagIds, userId],
  );
  const storage = {
    pageInteractions: new PageInteractionsStorage({ storage: database.db }),
  } as unknown as ConstructorParameters<typeof SaveTagsLogic>[0]["storage"];
  const logic = new SaveTagsLogic({ storage });
  return {
    database,
    tagIds,
    resolve: () =>
      Effect.runPromise(
        logic.resolveRequestedSaveTags({
          userId,
          payload: { tag_ids: tagIds },
        }),
      ),
  };
}

test("fails the save when its tags cannot be read", async () => {
  const { database, resolve } = await setup(1);
  await database.query(
    "alter table public.user_tags rename column user_id to unread_user_id",
    [],
  );

  // The test database logs a query that it refuses.
  await withExpectedConsoleCalls({
    expectations: [
      { method: "error", messageIncludes: 'column "user_id" does not exist' },
    ],
    run: () => expect(resolve()).rejects.toMatchObject({ code: "42703" }),
  });
}, 60_000);

test("reads more requested tags than one address can name", async () => {
  const { tagIds, resolve } = await setup(500);

  const tags = await resolve();

  expect(tags.map(({ id }) => id).sort()).toEqual([...tagIds].sort());
}, 60_000);
