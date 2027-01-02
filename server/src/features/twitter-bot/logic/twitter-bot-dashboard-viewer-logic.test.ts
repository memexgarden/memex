/**
 * What a signed-out visitor sees of an X account, on the isolated backend. X is
 * a test double that answers with the captured profile of NASA.
 */
import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestBackend, type TestBackend } from "../../core/tests/api";
import {
  createTestTwitterBot,
  createXAccount,
} from "../utils/test-twitter-bot-backend";

const nasa: { id: string; name: string; description: string } = JSON.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../../twitter/testing/captures/x-api-user-NASA.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ).outcome.body,
).data;
const handles: string[] = [];
let backend: TestBackend;

beforeAll(async () => {
  backend = await createTestBackend();
});

afterAll(async () => {
  await backend.db.query(
    "delete from public.content_entities where external_id = any($1)",
    [handles],
  );
  await backend.close();
});

async function createXUser(isPlaceholder: boolean) {
  const { id: userId } = await backend.createUser();
  const { handle } = createXAccount();
  handles.push(handle);
  await backend.db.query(
    `insert into public.user_public_profiles (user_id, metadata)
     values ($1, $2)
     on conflict (user_id) do update set metadata = excluded.metadata`,
    [userId, { x_com: { handle } }],
  );
  await backend.db.query(
    "update public.user_profiles set is_twitter_bot_placeholder = $2 where id = $1",
    [userId, isPlaceholder],
  );
  return { userId, handle };
}

async function readProfiles(handle: string) {
  const { rows } = await backend.db.query<{ id: string; name: string }>(
    `select id, metadata->>'author_name' as name from public.content_entities
      where type = 'twitterProfile' and external_id = $1`,
    [handle],
  );
  return rows;
}

/** The view of a visitor, with the handles that the bot asked X for. */
async function visit(handle: string) {
  const { services, workflows } = createTestTwitterBot(backend);
  const requests: string[] = [];
  services.twitter.fetchPublicXUserProfileByUsername = (username) =>
    Effect.sync(() => {
      requests.push(username);
      return { ...nasa, username, profileImageUrl: null };
    });
  const viewer = await Effect.runPromise(
    workflows.twitterBotWorkflow.resolveDashboardViewer({
      tid: handle,
      userId: null,
    }),
  );
  return { viewer, requests };
}

it("shows a visitor of a claimed account only the profile that is stored", async () => {
  const { handle } = await createXUser(false);

  expect(await visit(handle)).toEqual({
    viewer: { status: "claimed", twitterHandle: handle, isReadOnly: true },
    requests: [],
  });
  expect(await readProfiles(handle)).toEqual([]);

  const { rows } = await backend.db.query<{ id: string }>(
    `insert into public.content_entities (type, external_id, metadata)
     values ('twitterProfile', $1, $2) returning id`,
    [handle, { author_name: nasa.name, author_handle: handle }],
  );
  expect(await visit(handle)).toMatchObject({
    viewer: {
      status: "claimed",
      twitterProfile: { id: rows[0]!.id, author_name: nasa.name },
    },
    requests: [],
  });
});

it("still loads the profile of an account that nobody claimed", async () => {
  const { userId, handle } = await createXUser(true);

  const { viewer, requests } = await visit(handle);

  const profiles = await readProfiles(handle);
  expect(profiles).toEqual([{ id: expect.any(String), name: nasa.name }]);
  expect(viewer).toMatchObject({
    status: "active",
    userId,
    twitterProfile: { id: profiles[0]!.id, author_name: nasa.name },
  });
  expect(requests).toEqual([handle]);
});
