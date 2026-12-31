import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { ReaderTheme } from "./ReaderToolbar";
import { loadEpubChapters } from "@/lib/reader/epubText";

interface EpubReaderProps {
  bytes: Uint8Array;
  chapterIndex: number;
  fontSize: number;
  theme: ReaderTheme;
  onLoaded: (totalChapters: number) => void;
  onChapterChange: (chapter: number) => void;
  /** Called with the cleaned chapter HTML once the EPUB has loaded. */
  onChaptersLoaded?: (chapters: string[]) => void;
}

const THEME_CLASSES: Record<ReaderTheme, string> = {
  dark: "bg-[hsl(var(--background))] text-[hsl(var(--foreground))]",
  light: "bg-[hsl(var(--card))] text-[hsl(var(--foreground))]",
};

export function EpubReader({
  bytes,
  chapterIndex,
  fontSize,
  theme,
  onLoaded,
  onChaptersLoaded,
}: EpubReaderProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [chapters, setChapters] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        const loaded = await loadEpubChapters(bytes);
        if (loaded.length === 0) throw new Error("No readable chapters found in EPUB");
        if (!cancelled) {
          setChapters(loaded);
          onLoaded(loaded.length);
          onChaptersLoaded?.(loaded);
          setLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [bytes]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [chapterIndex]);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-[hsl(var(--muted-foreground))]">
        <Loader2 className="h-4 w-4 animate-spin" />
        Opening EPUB…
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-[hsl(var(--destructive))]">
        Could not open EPUB: {error}
      </div>
    );
  }

  const safeIdx = Math.max(0, Math.min(chapters.length - 1, chapterIndex - 1));
  return (
    <div ref={scrollRef} className={`flex-1 overflow-y-auto px-6 py-10 ${THEME_CLASSES[theme]}`}>
      <article
        dir="auto"
        data-reader-surface="epub"
        className="mx-auto max-w-2xl space-y-4 leading-relaxed [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:text-xl [&_h2]:font-semibold [&_img]:mx-auto [&_img]:max-w-full [&_p]:mb-4"
        style={{ fontSize: `${fontSize}px` }}
        dangerouslySetInnerHTML={{ __html: chapters[safeIdx] ?? "" }}
      />
    </div>
  );
}
