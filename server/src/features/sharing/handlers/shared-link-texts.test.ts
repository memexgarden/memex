import { beforeAll, expect, it } from "vitest";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import { createSharingCaller } from "./test-sharing-caller";
import {
  updateSharedLibraryEntryLinkMetadata,
  updateSharedLibraryEntryLinkMetadataOptions,
} from "./update-shared-library-entry-link-metadata";
import {
  updateSharedSearchLinkMetadata,
  updateSharedSearchLinkMetadataOptions,
} from "./update-shared-search-link-metadata";

type Texts = { title?: string; description?: string };

let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
  return () => backend.close();
});

/** A shared link with both texts, next to one that no change may reach. */
async function createLinks(type: "search_scope" | "library_entry") {
  const owner = await backend.createUser();
  const addLink = async () => {
    const pageId = type === "library_entry" ? crypto.randomUUID() : null;
    if (pageId) {
      await backend.db.query(
        `insert into public.content_entities (id, type, user_id, metadata)
         values ($1, 'web', $2, '{}')`,
        [pageId, owner.id],
      );
    }
    const id = crypto.randomUUID();
    await backend.db.query(
      `insert into public.shared_resources
         (id, owner_user_id, resource_type, resource_id, access_mode,
          public_token, public_token_hash, title, description, metadata)
       values ($1, $2, $3, $4, 'public_link', $5, $5, 'Old title', 'Old text', '{}')`,
      [id, owner.id, type, pageId, crypto.randomUUID()],
    );
    return id;
  };
  const readTexts = async (id: string) => {
    const { rows } = await backend.db.query(
      "select title, description from public.shared_resources where id = $1",
      [id],
    );
    return rows;
  };
  return {
    changedId: await addLink(),
    otherId: await addLink(),
    readTexts,
    caller: createSharingCaller({ backend, userId: owner.id }),
  };
}

const UNCHANGED = [{ title: "Old title", description: "Old text" }];

it.each<[Texts, object]>([
  [{ title: " Books " }, { title: "Books", description: "Old text" }],
  [{ description: "Novels" }, { title: "Old title", description: "Novels" }],
  [{ title: "" }, { title: null, description: "Old text" }],
  [
    { title: "Books", description: "" },
    { title: "Books", description: null },
  ],
])(
  "changes only the texts of a search link that %j names",
  async (texts, stored) => {
    const { changedId, otherId, readTexts, caller } =
      await createLinks("search_scope");

    await caller.call(
      updateSharedSearchLinkMetadata,
      { sharedResourceId: changedId, ...texts },
      updateSharedSearchLinkMetadataOptions,
    );

    expect(await readTexts(changedId)).toEqual([stored]);
    expect(await readTexts(otherId)).toEqual(UNCHANGED);
  },
);

it("refuses a change of a search link without a text", async () => {
  const { changedId, readTexts, caller } = await createLinks("search_scope");

  await expect(
    caller.call(
      updateSharedSearchLinkMetadata,
      { sharedResourceId: changedId },
      updateSharedSearchLinkMetadataOptions,
    ),
  ).rejects.toMatchObject({ httpStatus: 400 });
  expect(await readTexts(changedId)).toEqual(UNCHANGED);
});

it.each<[Texts, object]>([
  [{ title: "Books" }, { title: "Books", description: null }],
  [{}, { title: null, description: null }],
])(
  "still clears the absent texts of a library entry: %j",
  async (texts, stored) => {
    const { changedId, otherId, readTexts, caller } =
      await createLinks("library_entry");

    await caller.call(
      updateSharedLibraryEntryLinkMetadata,
      { sharedResourceId: changedId, ...texts },
      updateSharedLibraryEntryLinkMetadataOptions,
    );

    expect(await readTexts(changedId)).toEqual([stored]);
    expect(await readTexts(otherId)).toEqual(UNCHANGED);
  },
);

it("keeps the texts of a library entry when another account changes them", async () => {
  const { changedId, readTexts } = await createLinks("library_entry");
  const stranger = await backend.createUser();

  await expect(
    createSharingCaller({ backend, userId: stranger.id }).call(
      updateSharedLibraryEntryLinkMetadata,
      { sharedResourceId: changedId, title: "Not yours" },
      updateSharedLibraryEntryLinkMetadataOptions,
    ),
  ).rejects.toThrow("Shared link not found");
  expect(await readTexts(changedId)).toEqual(UNCHANGED);
});
