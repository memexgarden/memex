import { expect, it, onTestFinished } from "vitest";
import { getContentIdForUrl } from "@app/common/features/core/utils/content/content-entity-utils";
import { setupSharedReadApp } from "@/features/global-ui-state/ui/test-fixtures/shared-read-app";

it.each(["content_entities", "user_content_entities"])(
  "does not call a saved post unsaved when %s cannot be read",
  async (path) => {
    const { bgModules, failRequests, first, sql } = await setupSharedReadApp();
    const externalId = getContentIdForUrl(
      "https://www.reddit.com/r/buildinpublic/comments/1sdq3e8/grew_my_saas_to_52kmonth_in_10_months_using",
    );
    const { rows } = await sql.query<{ id: string }>(
      "insert into public.content_entities (type, external_id, metadata) values ('reddit', $1, '{}') returning id",
      [externalId],
    );
    const { id } = rows[0];
    onTestFinished(async () => {
      await sql.query("delete from public.content_entities where id = $1", [
        id,
      ]);
    });
    await sql.query(
      "insert into public.user_content_entities (user_id, content_id, content_type) values ($1, $2, 'reddit')",
      [first.user.id, id],
    );
    const read = () =>
      bgModules.pageInteractions.getContentInfoByExternalId({ externalId });

    const allowRequests = failRequests(path);
    await expect(read()).rejects.toMatchObject({
      message: expect.stringContaining("Failed to fetch"),
    });
    allowRequests();

    await expect(read()).resolves.toMatchObject({
      page: { id },
      unsaved: false,
    });
  },
  30_000,
);
