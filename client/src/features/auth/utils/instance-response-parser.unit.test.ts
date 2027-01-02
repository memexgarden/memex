import { expect, it } from "vitest";
import { serializeRpcError } from "@app/common/features/core/utils/serialize-error";
import { parseSessionTokens } from "./instance-response-parser";

it("reports which tokens are missing, without the tokens that came", async () => {
  const error: unknown = await parseSessionTokens({
    access_token: "secret-access-token",
    refresh_token: "",
  }).catch((failure: unknown) => failure);

  expect(error).toMatchObject({
    issues: [{ path: ["refresh_token"], expected: "nonempty string" }],
  });
  expect(String(error)).not.toContain("secret-access-token");
  expect(serializeRpcError(error)).toEqual({
    error: { message: "ValidationError", name: "ValidationError" },
  });
});
