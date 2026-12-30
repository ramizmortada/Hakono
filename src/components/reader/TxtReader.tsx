import { useEffect, useMemo, useRef } from "react";
import type { ReaderTheme } from "./ReaderToolbar";

interface TxtReaderProps {
  bytes: Uint8Array;
  page: number;
  fontSize: number;
  theme: ReaderTheme;
  onLoaded: (totalPages: number) => void;
}

const CHARS_PER_PAGE = 2600;

const THEME_CLASSES: Record<ReaderTheme, string> = {
  dark: "bg-[hsl(var(--background))] text-[hsl(var(--foreground))]",
  light: "bg-[hsl(var(--card))] text-[hsl(var(--foreground))]",
};

export function TxtReader({
  bytes,
  page,
  fontSize,
  theme,
  onLoaded,
}: TxtReaderProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pages = useMemo(() => {
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    if (!text.trim()) return [""];
    const chunks: string[] = [];
    let cursor = 0;
    while (cursor < text.length) {
      let end = Math.min(text.length, cursor + CHARS_PER_PAGE);
      if (end < text.length) {
        const nl = text.lastIndexOf("\n", end);
        if (nl > cursor + CHARS_PER_PAGE * 0.6) end = nl + 1;
      }
      chunks.push(text.slice(cursor, end));
      cursor = end;
    }
    return chunks;
  }, [bytes]);

  useEffect(() => {
    onLoaded(pages.length);
  }, [pages.length, onLoaded]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [page]);

  const safeIdx = Math.max(0, Math.min(pages.length - 1, page - 1));
  return (
    <div ref={scrollRef} className={`flex-1 overflow-y-auto px-6 py-10 ${THEME_CLASSES[theme]}`}>
      <pre
        dir="auto"
        className="mx-auto max-w-2xl whitespace-pre-wrap font-sans leading-relaxed"
        style={{ fontSize: `${fontSize}px` }}
      >
        {pages[safeIdx] ?? ""}
      </pre>
    </div>
  );
}
