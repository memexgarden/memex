import assert from "node:assert/strict";
import test from "node:test";
import {
  createDatabaseTemplate,
  openTestDatabase,
} from "../testing/e2e/pglite/database.ts";

test("a fresh PGlite template applies the snapshot and records its migrations", async (t) => {
  const connection = await openTestDatabase(await createDatabaseTemplate());
  t.after(() => connection.close());

  const { rows } = await connection.driver.query(
    `select to_regclass('public.content_entities') is not null as has_schema,
            exists (select from memex_migrations.ledger) as has_history`,
  );
  assert.deepEqual(rows, [{ has_schema: true, has_history: true }]);
});
