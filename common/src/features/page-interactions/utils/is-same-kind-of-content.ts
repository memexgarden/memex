/** A save of a video uses the stored data of its Short, and the reverse. */
export function isSameKindOfContent(
  storedType: string,
  savedType: string,
): boolean {
  const isVideo = (type: string) =>
    type === "youtube" || type === "youtubeShorts";
  return (
    storedType === savedType || (isVideo(storedType) && isVideo(savedType))
  );
}
