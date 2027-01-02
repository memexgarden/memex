import { expect, it } from "vitest";
import { SAVE_INSUFFICIENT_CREDITS_ERROR_CODE } from "@app/common/features/entitlements/types";
import { isKindleReauthError } from "./kindle-annotation-helpers";
import { assertKindleItemsSaved, toKindleSaveError } from "./kindle-save-error";

const NO_CREDITS = "You have no credits left.";
const DATABASE_ERROR = "canceling statement due to statement timeout";

it("shows the credit advice of a mixed batch and keeps every failure in the cause", () => {
  let thrown: unknown;
  try {
    assertKindleItemsSaved({
      results: [
        { ok: false, error: DATABASE_ERROR },
        {
          ok: false,
          error: NO_CREDITS,
          errorCode: SAVE_INSUFFICIENT_CREDITS_ERROR_CODE,
        },
      ],
    });
  } catch (error) {
    thrown = error;
  }

  expect(toKindleSaveError(thrown)).toMatchObject({
    message: NO_CREDITS,
    errorCode: SAVE_INSUFFICIENT_CREDITS_ERROR_CODE,
    cause: { message: `${DATABASE_ERROR}\n${NO_CREDITS}` },
  });
});

it("keeps the text of a sign-in error only when the batch has no other failure", () => {
  const signIn = new Error("Kindle session is not authorized");
  const mixed = new Error(`${signIn.message}\n${DATABASE_ERROR}`);

  expect(toKindleSaveError(signIn)).toBe(signIn);
  expect(toKindleSaveError(mixed)).toMatchObject({
    message: "Could not save the Kindle books and highlights. Try again.",
    cause: mixed,
  });
});

it("asks for no new sign-in when the database ends its own session", () => {
  const timeout = new Error(
    "terminating connection due to idle-session timeout",
  );

  expect(isKindleReauthError(timeout)).toBe(false);
  expect(toKindleSaveError(timeout)).toMatchObject({
    message: "Could not save the Kindle books and highlights. Try again.",
    cause: timeout,
  });
});
