import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpenText, Check, ChevronDown, Headphones } from "lucide-react";
import type { PlaylistPart } from "@/lib/reader/audio/types";
import { cn } from "@/lib/utils";
import { useDismiss } from "./useDismiss";

export interface AudioSourceDocument {
  filePath: string;
  fileName: string;
}

export interface AudioSourceSelectProps {
  /** Ordered audio parts (natural sort already applied). */
  audioParts: PlaylistPart[];
  activePartIndex: number;
  onSelectPart: (index: number) => void;
  /** Text documents the book has attached (readable formats only). */
  documentFiles: AudioSourceDocument[];
  /** Document currently shown in the reader pane, or null in Listen mode. */
  activeDocumentPath: string | null;
  onSelectDocument: (filePath: string) => void;
  /** Drop the document and return to Listen mode (audio keeps playing). */
  onListenOnly: () => void;
}

function baseName(path: string): string {
  return path.split(/[/\\]/).pop() || path;
}

/**
 * Dock row-1 identity picker: audiobook parts and text documents of one book.
 * Renders nothing when there is only one audio part and no text documents.
 */
export function AudioSourceSelect({
  audioParts,
  activePartIndex,
  onSelectPart,
  documentFiles,
  activeDocumentPath,
  onSelectDocument,
  onListenOnly,
}: AudioSourceSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const dismiss = useCallback(() => setOpen(false), []);
  useDismiss(open, rootRef, dismiss);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>('[data-source-active="true"]');
    el?.scrollIntoView({ block: "nearest" });
  }, [open]);

  const hasAudioChoices = audioParts.length > 0;
  const hasTextChoices = documentFiles.length > 0;
  if (audioParts.length <= 1 && !hasTextChoices) return null;

  const textActive = activeDocumentPath != null;
  const currentIndex =
    activePartIndex >= 0 && activePartIndex < audioParts.length ? activePartIndex : 0;
  const currentPart = audioParts[currentIndex];
  const label = textActive
    ? `Text - ${baseName(activeDocumentPath)}`
    : `Audiobook - ${currentPart?.fileName ?? ""}`;
  const showPartCounter = !textActive && audioParts.length > 1;

  const selectPart = (index: number) => {
    setOpen(false);
    onSelectPart(index);
  };
  const selectDocument = (filePath: string) => {
    setOpen(false);
    onSelectDocument(filePath);
  };

  return (
    <div ref={rootRef} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={`Source: ${label}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex h-7 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
      >
        {textActive ? (
          <BookOpenText
            className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]"
            strokeWidth={1.75}
          />
        ) : (
          <Headphones
            className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]"
            strokeWidth={1.75}
          />
        )}
        {showPartCounter && currentPart && (
          <span className="shrink-0 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
            {currentIndex + 1}/{audioParts.length}
          </span>
        )}
        <span className="min-w-0 truncate">{textActive ? label : currentPart?.fileName ?? label}</span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))] transition-transform",
            open && "rotate-180",
          )}
          strokeWidth={1.75}
        />
      </button>

      {open && (
        <div
          ref={listRef}
          role="listbox"
          aria-label="Book sources"
          className="absolute bottom-9 left-0 z-40 flex max-h-80 w-72 max-w-[80vw] flex-col overflow-y-auto rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1 shadow-lg"
        >
          {hasAudioChoices && (
            <div role="group" aria-label="Audiobook" className="flex flex-col">
              <p className="truncate px-2.5 pb-0.5 pt-2 text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                Audiobook
              </p>
              {audioParts.map((part, index) => {
                const active = !textActive && index === currentIndex;
                return (
                  <button
                    key={part.filePath}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-source-active={active ? "true" : undefined}
                    onClick={() => selectPart(index)}
                    className={cn(
                      "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                      active
                        ? "bg-[hsl(var(--foreground)/0.1)] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--foreground)/0.72)] hover:bg-[hsl(var(--foreground)/0.06)] hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    {audioParts.length > 1 && (
                      <span className="w-7 shrink-0 font-mono text-[11px] text-[hsl(var(--muted-foreground))] tabular-nums">
                        {index + 1}
                      </span>
                    )}
                    <span className="min-w-0 flex-1 truncate">{part.fileName}</span>
                    {active && (
                      <Check
                        className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--foreground))]"
                        strokeWidth={2}
                      />
                    )}
                  </button>
                );
              })}
              {textActive && (
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => {
                    setOpen(false);
                    onListenOnly();
                  }}
                  className="mt-0.5 flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[hsl(var(--foreground)/0.72)] transition-colors hover:bg-[hsl(var(--foreground)/0.06)] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                >
                  <Headphones
                    className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]"
                    strokeWidth={1.75}
                  />
                  <span className="min-w-0 flex-1 truncate">Listen (audio only)</span>
                </button>
              )}
            </div>
          )}

          {hasTextChoices && (
            <div
              role="group"
              aria-label="Text"
              className={cn("flex flex-col", hasAudioChoices && "mt-1 border-t border-[hsl(var(--border))] pt-1")}
            >
              <p className="truncate px-2.5 pb-0.5 pt-1.5 text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                Text
              </p>
              {documentFiles.map((doc) => {
                const active = activeDocumentPath === doc.filePath;
                return (
                  <button
                    key={doc.filePath}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-source-active={active ? "true" : undefined}
                    onClick={() => selectDocument(doc.filePath)}
                    className={cn(
                      "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]",
                      active
                        ? "bg-[hsl(var(--foreground)/0.1)] text-[hsl(var(--foreground))]"
                        : "text-[hsl(var(--foreground)/0.72)] hover:bg-[hsl(var(--foreground)/0.06)] hover:text-[hsl(var(--foreground))]",
                    )}
                  >
                    <BookOpenText
                      className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--muted-foreground))]"
                      strokeWidth={1.75}
                    />
                    <span className="min-w-0 flex-1 truncate">{doc.fileName}</span>
                    {active && (
                      <Check
                        className="h-3.5 w-3.5 shrink-0 text-[hsl(var(--foreground))]"
                        strokeWidth={2}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
