import { expect, it } from "vitest";
import { getFileNameFromContentDisposition } from "./get-file-name-from-content-disposition";

it.each([
  [`attachment; filename="paper.pdf"; filename*=UTF-8''%E0%A4%A`, "paper.pdf"],
  [`attachment; filename*=UTF-8''%E0%A4%A`, undefined],
  [`attachment; filename="a.pdf"; filename*=UTF-8''%C3%A4.pdf`, "ä.pdf"],
])("reads the file name of %s", (header, name) => {
  expect(getFileNameFromContentDisposition(header)).toBe(name);
});
