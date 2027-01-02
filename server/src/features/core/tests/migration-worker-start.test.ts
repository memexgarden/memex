/** The start of the real worker process. Its database is not reachable. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";

const SERVER_ROOT = path.resolve(__dirname, "../../../..");
const CLOSED_PORT = "http://127.0.0.1:1";
const LISTENING = "[user-data-migration-worker] listening";

/** Runs until the worker listens or ends. */
async function startWorker(env: Record<string, string>) {
  const worker = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      path.join(SERVER_ROOT, "src/runtime/user-data-migration/index.ts"),
    ],
    {
      cwd: SERVER_ROOT,
      env: {
        TSX_TSCONFIG_PATH: path.join(SERVER_ROOT, "tsconfig.json"),
        PORT: "0",
        MEMEX_API_URL: CLOSED_PORT,
        MEMEX_SERVICE_ROLE_KEY: "test",
        MEMEX_DIRECT_DATABASE_URL: "postgres://127.0.0.1:1/test",
        V1_FIREBASE_SERVICE_ACCOUNT_JSON: "test",
        V1_FIREBASE_API_KEY: "test",
        V1_PDF_STORAGE_BUCKET_URL: CLOSED_PORT,
        V1_PDF_STORAGE_ACCESS_KEY_ID: "test",
        V1_PDF_STORAGE_SECRET_ACCESS_KEY: "test",
        BACKGROUND_WORKER_SERVICE_TOKEN: "test",
        MIGRATION_WORKER_TOKEN: "test",
        ...env,
      },
    },
  );
  onTestFinished(() => void worker.kill("SIGKILL"));
  const ended = once(worker, "close");
  let output = "";
  const listens = new Promise<void>((resolve) => {
    for (const stream of [worker.stdout, worker.stderr]) {
      stream.on("data", (chunk) => {
        output += String(chunk);
        if (output.includes(LISTENING)) resolve();
      });
    }
  });
  await Promise.race([listens, ended]);
  return { exitCode: worker.exitCode, output };
}

it.each(["SAVE_CONTENT_BULK_IMPORT_WORKER_URL", "BACKGROUND_WORKERS_URL"])(
  "starts with the address of the bulk import in %s",
  async (name) => {
    const { output } = await startWorker({ [name]: CLOSED_PORT });
    expect(output).toContain(LISTENING);
  },
  60_000,
);

it("refuses to start with only the address for transcription", async () => {
  const { exitCode, output } = await startWorker({
    MEDIA_TRANSCRIPTION_WORKER_URL: CLOSED_PORT,
  });
  expect(exitCode).toBe(1);
  expect(output).toContain("startup failed");
}, 60_000);
