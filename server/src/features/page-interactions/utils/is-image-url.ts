import { IMAGE_EXTENSIONS } from "./save-content-entity-shared";

export function isImageUrl(url: string): boolean {
  // A file name in the query alone can be a search text, not an image.
  const [address] = url.split("?");
  return [url, address].every((value) =>
    IMAGE_EXTENSIONS.some((ext) => value.toLowerCase().endsWith(ext)),
  );
}
