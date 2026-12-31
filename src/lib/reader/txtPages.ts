// Shared TXT chunking used by TxtReader and the read-aloud document builder.

export const TXT_CHARS_PER_PAGE = 2600;

export function decodeTxtBytes(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

/**
 * Split plain text into reader pages of about `TXT_CHARS_PER_PAGE` characters,
 * preferring a newline boundary in the last 40% of the page window.
 */
export function splitTxtPages(text: string): string[] {
  if (!text.trim()) return [""];
  const chunks: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let end = Math.min(text.length, cursor + TXT_CHARS_PER_PAGE);
    if (end < text.length) {
      const nl = text.lastIndexOf("\n", end);
      if (nl > cursor + TXT_CHARS_PER_PAGE * 0.6) end = nl + 1;
    }
    chunks.push(text.slice(cursor, end));
    cursor = end;
  }
  return chunks;
}
