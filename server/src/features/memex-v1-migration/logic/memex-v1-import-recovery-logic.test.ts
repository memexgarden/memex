import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { expect, it, onTestFinished } from "vitest";
import { createTestBackend } from "../../core/tests/api";
import { hoursAgo, setUpOldRequests } from "../../core/tests/test-old-requests";
import { MemexV1MigrationStorage } from "../storage/memex-v1-migration-storage";
import { MemexV1ImportRecoveryLogic } from "./memex-v1-import-recovery-logic";

const DAY = 24;

it("resumes recent collections, ends old ones and leaves other imports", async () => {
  const backend = await createTestBackend();
  onTestFinished(() => backend.close());
  const app = await setUpOldRequests(backend);
  const addImport = async (hold: string | null, days: number) => {
    const { id: userId } = await backend.createUser();
    return app.addRequest({
      user_id: userId,
      source: "save-content-bulk-import",
      overall_status: "running",
      fetch_status: "running",
      updated_at: hoursAgo(days * DAY),
      original_payload: { import: "memex-v1" },
      result_payload: { legacyFirebaseUid: randomUUID(), hold },
    });
  };
  const recent = await addImport("collecting", 1);
  const old = await addImport("collecting", 80);
  const paused = await addImport("paused", 80);
  const saving = await addImport(null, 1);
  const storage = new MemexV1MigrationStorage({ db: app.deps.db });

  const resumed = await Effect.runPromise(
    new MemexV1ImportRecoveryLogic({
      imports: {
        // Other tests collect imports in the same table.
        listCollectingImports: () =>
          storage
            .listCollectingImports()
            .pipe(Effect.map((rows) => app.own(rows, ({ id }) => id))),
        failUnchangedCollection: (...collection) =>
          storage.failUnchangedCollection(...collection),
      },
      storage: {},
      services: app.deps.services,
    }).findImportsToResume(),
  );

  expect(resumed).toEqual([recent]);
  expect(await app.read(old)).toMatchObject({
    overall_status: "failed",
    last_error_message: expect.stringContaining("Start it again"),
  });
  for (const id of [recent, paused, saving]) {
    expect(await app.read(id)).toMatchObject({ overall_status: "running" });
  }
}, 30_000);
