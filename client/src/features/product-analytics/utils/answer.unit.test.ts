import { expect, test } from "vitest";
import { getNewest, type Answer } from "./answer";

const EARLIER = "2026-12-01T12:00:00.000Z";
const LATER = "2026-12-02T12:00:00.000Z";
const answer = (
  consent: Answer["consent"],
  decidedAt: string | null,
): Answer => ({ consent, decidedAt, deletionKey: null });

test("settings from before change no answer, except a no of a device with a late clock", () => {
  const yes = answer("granted", LATER);
  expect(getNewest(yes, answer(null, null))).toEqual(yes);
  expect(
    getNewest(answer("denied", LATER), answer("granted", EARLIER)),
  ).toEqual(answer("denied", LATER));
  expect(getNewest(yes, answer("denied", EARLIER))).toEqual(
    answer("denied", LATER),
  );
  expect(getNewest(answer("denied", EARLIER), yes)).toEqual(yes);
  expect(getNewest(undefined, yes)).toEqual(yes);
});
