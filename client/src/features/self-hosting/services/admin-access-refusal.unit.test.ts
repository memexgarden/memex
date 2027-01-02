import { afterEach, expect, it, vi } from "vitest";
import { runBoundaryEffect } from "@app/common/features/core/utils/boundary-effect";
import { AdminUpdateService } from "./admin-update-service";

afterEach(() => {
  vi.unstubAllGlobals();
});

function readStatus(code?: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ message: "Refused", code }, { status: 403 }),
    ),
  );
  return runBoundaryEffect(
    new AdminUpdateService().status({
      publicOrigin: "https://alpha.example",
      accessToken: "token-1",
    }),
  );
}

it("reads a refused account as no admin", async () => {
  await expect(readStatus("NOT_INSTANCE_ADMIN")).resolves.toBeNull();
});

it("does not read a refused origin as no admin", async () => {
  await expect(readStatus("ORIGIN_NOT_ALLOWED")).rejects.toMatchObject({
    status: 403,
    code: "ORIGIN_NOT_ALLOWED",
  });
});

it("does not read a refusal without a code as no admin", async () => {
  await expect(readStatus()).rejects.toMatchObject({
    status: 403,
    code: undefined,
  });
});
