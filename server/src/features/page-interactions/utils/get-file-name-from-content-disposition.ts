/** A source can send a malformed name. The other names still count then. */
function decodeFileName(encoded: string): string | undefined {
  try {
    return decodeURIComponent(encoded).trim() || undefined;
  } catch (error) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
}

export function getFileNameFromContentDisposition(
  contentDisposition?: string,
): string | undefined {
  const utf8Match = contentDisposition?.match(/filename\*=UTF-8''([^;]+)/i);
  const utf8Name = utf8Match?.[1] && decodeFileName(utf8Match[1]);
  if (utf8Name) {
    return utf8Name;
  }

  const quotedMatch = contentDisposition?.match(/filename="([^"]+)"/i);
  if (quotedMatch?.[1]) {
    return quotedMatch[1].trim() || undefined;
  }

  const bareMatch = contentDisposition?.match(/filename=([^;]+)/i);
  return bareMatch?.[1]?.trim() || undefined;
}
