import { useEffect, useRef, useState } from "react";
import JSZip from "jszip";
import { Loader2 } from "lucide-react";
import type { ReaderTheme } from "./ReaderToolbar";

interface EpubReaderProps {
  bytes: Uint8Array;
  chapterIndex: number;
  fontSize: number;
  theme: ReaderTheme;
  onLoaded: (totalChapters: number) => void;
  onChapterChange: (chapter: number) => void;
}

const THEME_CLASSES: Record<ReaderTheme, string> = {
  dark: "bg-[hsl(var(--background))] text-[hsl(var(--foreground))]",
  light: "bg-[hsl(var(--card))] text-[hsl(var(--foreground))]",
};

function resolveZipPath(baseDir: string, href: string): string {
  const cleanHref = decodeURIComponent(href.split("#")[0]);
  if (!baseDir) return cleanHref.replace(/^\//, "");
  const parts = `${baseDir}/${cleanHref}`.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

function extractReadableHtml(rawXhtml: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawXhtml, "text/html");
  doc.querySelectorAll("script, style, iframe, object, embed, link").forEach((n) => n.remove());
  return doc.body?.innerHTML || rawXhtml;
}

export function EpubReader({
  bytes,
  chapterIndex,
  fontSize,
  theme,
  onLoaded,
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
        const zip = await JSZip.loadAsync(bytes);
        const containerXml = await zip.file("META-INF/container.xml")?.async("string");
        if (!containerXml) throw new Error("Missing META-INF/container.xml");
        const parser = new DOMParser();
        const containerDoc = parser.parseFromString(containerXml, "application/xml");
        const rootfilePath = containerDoc
          .querySelector("rootfile")
          ?.getAttribute("full-path");
        if (!rootfilePath) throw new Error("Missing OPF rootfile path");
        const opfDir = rootfilePath.includes("/")
          ? rootfilePath.slice(0, rootfilePath.lastIndexOf("/"))
          : "";
        const opfXml = await zip.file(rootfilePath)?.async("string");
        if (!opfXml) throw new Error(`Missing OPF file: ${rootfilePath}`);
        const opfDoc = parser.parseFromString(opfXml, "application/xml");

        const manifest = new Map<string, string>();
        opfDoc.querySelectorAll("manifest > item").forEach((item) => {
          const id = item.getAttribute("id");
          const href = item.getAttribute("href");
          if (id && href) manifest.set(id, resolveZipPath(opfDir, href));
        });

        const spineIds: string[] = [];
        opfDoc.querySelectorAll("spine > itemref").forEach((ref) => {
          const idref = ref.getAttribute("idref");
          if (idref) spineIds.push(idref);
        });

        const loaded: string[] = [];
        for (const id of spineIds) {
          const path = manifest.get(id);
          if (!path) continue;
          const file = zip.file(path);
          if (!file) continue;
          const html = await file.async("string");
          const clean = extractReadableHtml(html);
          if (clean.replace(/<[^>]+>/g, "").trim().length > 0) {
            loaded.push(clean);
          }
        }
        if (loaded.length === 0) throw new Error("No readable chapters found in EPUB");
        if (!cancelled) {
          setChapters(loaded);
          onLoaded(loaded.length);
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
        className="mx-auto max-w-2xl space-y-4 leading-relaxed [&_h1]:text-2xl [&_h1]:font-semibold [&_h2]:text-xl [&_h2]:font-semibold [&_img]:mx-auto [&_img]:max-w-full [&_p]:mb-4"
        style={{ fontSize: `${fontSize}px` }}
        dangerouslySetInnerHTML={{ __html: chapters[safeIdx] ?? "" }}
      />
    </div>
  );
}
