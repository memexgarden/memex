import { Logic } from "@app/common/features/core/logic/logic";
import { timingSafeEqual } from "node:crypto";

import type { MigrationWorkerResponse } from "../types";

function readRunId(payload: unknown): unknown {
  return payload !== null && typeof payload === "object" && "runId" in payload
    ? payload.runId
    : undefined;
}

function tokensMatch(
  expectedToken: string | undefined,
  suppliedToken: string | undefined,
): boolean {
  if (!expectedToken || !suppliedToken) return false;
  const expected = Buffer.from(expectedToken);
  const supplied = Buffer.from(suppliedToken);
  return (
    expected.length === supplied.length && timingSafeEqual(expected, supplied)
  );
}

interface MemexV1MigrationWorkerAdminLogicProps {
  runner: { startRun(importId: string): void };
  environment: Partial<Pick<NodeJS.ProcessEnv, "MIGRATION_WORKER_TOKEN">>;
}

export class MemexV1MigrationWorkerAdminLogic extends Logic<
  MemexV1MigrationWorkerAdminLogicProps,
  Record<string, never>
> {
  constructor(deps: MemexV1MigrationWorkerAdminLogicProps) {
    super({ deps, initialState: {} });
  }

  /** Accepts one import. Its collection goes on after the response. */
  startRun(
    token: string | undefined,
    payload: unknown,
  ): MigrationWorkerResponse {
    if (
      !tokensMatch(this.deps.environment.MIGRATION_WORKER_TOKEN?.trim(), token)
    )
      return { status: 401, body: { error: "unauthorized" } };
    const runId = readRunId(payload);
    if (typeof runId !== "string" || !runId.trim())
      return { status: 400, body: { error: "missing_run_id" } };
    this.deps.runner.startRun(runId.trim());
    return { status: 202, body: { accepted: true } };
  }
}
