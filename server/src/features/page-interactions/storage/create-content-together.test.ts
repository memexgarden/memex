/** Two saves can both find that an item is new. Storage and database are real. */
import { expect, onTestFinished, test } from "vitest";
import type { ContentEntity } from "@app/common/features/page-interactions/types";
import { PageInteractionsLogic } from "@app/common/features/page-interactions/logic/page-interactions-logic";
import { PageInteractionsStorage } from "@app/common/features/page-interactions/storage/page-interactions-storage";
import { ContentBodyStorage } from "../../content-bodies/storage/content-body-storage";
import { openIsolatedDatabase } from "../../core/tests/isolated-database";
import { createContentEntityMetadataWrites } from "./content-entity-metadata-write-storage";
import { mapUserOwnedContentIdDeterministic } from "@app/common/features/core/utils/content/content-id-policy";
import capture from "../../../../../testing/e2e/captures/wikipedia-crumpet.json";
import recordedPost from "../../twitter/testing/preview-seeds/oli_tools/tweet-2035654211657240706.json";
import { parseTweetPayload } from "../../twitter/utils/parse-tweet-payload";

const POST_ID = "2035654211657240706";
const { author_name, text } = parseTweetPayload(recordedPost, POST_ID);
// The recorded answer of a real page, and the title in it.
const PAGE = {
  type: "web",
  external_id: capture.request.url,
  url: capture.request.url,
};
const TITLE = "Crumpet - Simple English Wikipedia, the free encyclopedia";
const { provider } = capture.provenance;

async function setup() {
  const database = await openIsolatedDatabase();
  onTestFinished(() => database.close());
  const pageInteractions = new PageInteractionsLogic({
    storage: new PageInteractionsStorage({
      storage: database.db,
      metadataWrites: createContentEntityMetadataWrites(
        new ContentBodyStorage(database.objects),
      ),
    }),
  });
  return {
    createUser: database.createUser,
    save: (userId: string, data: object) =>
      pageInteractions.saveContentEntity({
        userId,
        data: data as ContentEntity,
      }),
    stored: () =>
      database.query<{ id: string; metadata: Record<string, unknown> }>(
        "select id, metadata from public.content_entities",
        [],
      ),
  };
}

test("keeps the first copy of a shared post that two accounts save together", async () => {
  const { createUser, save, stored } = await setup();
  const accounts = [await createUser(), await createUser()];
  const post = { type: "twitter", external_id: POST_ID };
  const copies = [{ author_name }, { text }];

  const saves = await Promise.all(
    copies.map((copy, index) => save(accounts[index], { ...post, ...copy })),
  );

  expect(saves.map(({ isNew }) => isNew).sort()).toEqual([false, true]);
  const first = saves.findIndex(({ isNew }) => isNew);
  expect(await stored()).toEqual([
    { id: saves[first].contentEntityId, metadata: copies[first] },
  ]);
}, 60_000);

test("keeps the details of both saves of a page that one account sends together", async () => {
  const { createUser, save, stored } = await setup();
  const userId = await createUser();
  const saves = await Promise.all([
    save(userId, { ...PAGE, title: TITLE }),
    save(userId, { ...PAGE, site_name: provider }),
  ]);

  expect(await stored()).toEqual([
    {
      id: saves[0].contentEntityId,
      metadata: expect.objectContaining({
        title: TITLE,
        site_name: provider,
      }),
    },
  ]);
  expect(saves.map(({ isNew }) => isNew).sort()).toEqual([false, true]);
}, 60_000);

test.each([
  { type: "annotation", text: "A note" },
  { type: "web", title: "No address" },
])(
  "refuses a page whose computed ID another account took for its own $type",
  async (taken) => {
    const { createUser, save, stored } = await setup();
    const [owner, other] = [await createUser(), await createUser()];
    const id = await mapUserOwnedContentIdDeterministic({
      userId: owner,
      type: "web",
      externalId: PAGE.external_id,
    });
    await save(other, { ...taken, id });
    const before = await stored();

    await expect(save(owner, { ...PAGE, title: TITLE })).rejects.toThrow(
      "This item cannot be saved to your account.",
    );

    expect(await stored()).toEqual(before);
  },
  60_000,
);
