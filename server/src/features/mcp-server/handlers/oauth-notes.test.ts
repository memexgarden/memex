import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it, onTestFinished } from "vitest";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { recordedPage } from "../../../../../testing/e2e/page-recordings";
import { createTestBackend, type TestBackend } from "~/features/core/tests/api";
import { clearMcpOAuthEnvForEachTest } from "./test-oauth-linking-harness";
import { createOAuthTestClient } from "./test-oauth-linking-helpers";

clearMcpOAuthEnvForEachTest();

async function connect({
  backend,
  userId,
  scope = "api:read api:write",
}: {
  backend: TestBackend;
  userId: string;
  scope?: string;
}) {
  const origin = backend.stack.baseUrl;
  const resource = `${origin}/api/mcp`;
  const oauth = await createOAuthTestClient({ backend, userId, origin });
  const { access_token } = await oauth.mintTokens(resource, scope);
  const client = new Client({ name: "memex-test", version: "1.0.0" });
  const headers = { authorization: `Bearer ${access_token}` };
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers },
    }),
  );
  onTestFinished(() => client.close());
  const call = async (name: string, path: string, input: object) => {
    const result = await client.callTool({ name, arguments: { path, input } });
    const [{ text }] = result.content as { text: string }[];
    return {
      isError: result.isError === true,
      text,
      data: result.structuredContent as Record<string, unknown> | undefined,
    };
  };
  return { call, client, headers };
}

it("creates and reads private notes with a token issued for the MCP resource", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const owner = await backend.createUser();
  const url = "https://en.wikipedia.org/wiki/Sourdough";
  const html = recordedPage(url).body.toString();
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim();
  if (!title) throw new Error("Article title missing");
  const page = await backend.callFunction<{ entity: { id: string } }>(
    "save-content-entity",
    {
      as: owner,
      body: {
        data: {
          type: "web",
          url,
          title,
          html,
          external_id: getContentIdForUrl(url),
        },
      },
    },
  );
  expect(page.status).toBe(200);
  const contentId = page.body.entity.id;
  const { call, headers, client } = await connect({
    backend,
    userId: owner.id,
  });
  const note = { textRange: { quote: title }, text: title, private: true };
  const list = { contentId };
  for (const name of [
    "get-references-for-content-id",
    "save-content-entity",
    "execute-action",
  ]) {
    const direct = await backend.callFunction(name, { headers, body: list });
    expect(direct.status, name).toBe(401);
  }

  const { tools } = await client.listTools();
  expect(tools.find((tool) => tool.name === "write")?.description).toContain(
    "exactly one of contentId or url and at least one of textRange or timeRange",
  );
  const missing = await call("write", "notes.create", {
    contentId,
    text: title,
  });
  expect(missing.isError).toBe(true);
  expect(missing.text).toContain(
    "Provide at least one of textRange or timeRange",
  );

  const ids: string[] = [];
  for (const target of [{ contentId }, { url }]) {
    const created = await call("write", "notes.create", { ...target, ...note });
    expect(created.isError, created.text).toBe(false);
    const output = created.data?.output as { entity: { id: string } };
    ids.push(output.entity.id);
  }
  const readOnly = await connect({
    backend,
    userId: owner.id,
    scope: "api:read",
  });
  const listed = await readOnly.call("read", "notes.list_for_content", list);
  expect(listed.isError, listed.text).toBe(false);
  expect(new Set(ids).size).toBe(2);
  expect(listed.data).toMatchObject({
    output: {
      annotations: expect.arrayContaining(
        ids.map((id) => expect.objectContaining({ id })),
      ),
    },
  });
  const refused = await readOnly.call("read", "notes.create", {
    contentId,
    ...note,
  });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain("missing required scope: api:write");
  expect(
    (await readOnly.client.listTools()).tools.map((tool) => tool.name),
  ).not.toContain("write");

  const writeOnly = await connect({
    backend,
    userId: owner.id,
    scope: "api:write",
  });
  const noRead = await writeOnly.call("write", "notes.list_for_content", list);
  expect(noRead.isError).toBe(true);
  expect(noRead.text).toContain("missing required scope: api:read");

  const other = await backend.createUser();
  const stranger = await connect({ backend, userId: other.id });
  const hidden = await stranger.call("read", "notes.list_for_content", {
    contentId,
    userId: owner.id,
  });
  expect(hidden.data, hidden.text).toMatchObject({
    output: { annotations: [] },
  });
  for (const id of ids) expect(hidden.text).not.toContain(id);
  const denied = await stranger.call("write", "notes.create", {
    contentId: ids[0],
    userId: owner.id,
    ...note,
  });
  expect(denied.isError).toBe(true);
  expect(denied.text).toContain("This item cannot be saved to your account.");

  const { rows } = await backend.db.query(
    `select c.id, c.user_id, r.target_id, c.metadata->'private' as private
     from public.content_entities c
     left join public.content_entities_relationships r on r.source_id = c.id and r.target_id = $1
     where c.type = 'annotation' and c.user_id = any($2::uuid[])`,
    [contentId, [owner.id, other.id]],
  );
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(
    expect.arrayContaining(
      ids.map((id) => ({
        id,
        user_id: owner.id,
        target_id: contentId,
        private: true,
      })),
    ),
  );
}, 90_000);
