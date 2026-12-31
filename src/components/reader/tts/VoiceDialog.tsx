import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  Download,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Trash2,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, assetUrl, listenTtsComponentProgress } from "@/lib/api";
import type {
  TtsComponentProgress,
  TtsStatus,
  TtsVoiceStatus,
} from "@/types";
import { cn } from "@/lib/utils";

export interface VoiceDialogHighlight {
  kind: "runtime" | "voice";
  id?: string | null;
}

export interface VoiceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  theme: "dark" | "light";
  status: TtsStatus | null;
  onStatusChange: (status: TtsStatus) => void;
  /** Missing component to pre-highlight (first-run read-aloud prompt). */
  highlight?: VoiceDialogHighlight | null;
  /** Active read-aloud voice id (Piper voice id or "system"). */
  activeVoiceId?: string | null;
  readAloudActive?: boolean;
  /** Start read-aloud with this voice and close the dialog. */
  onUseVoice?: (voiceId: string) => void;
  /** Inline notice when the open document has no readable text. */
  documentNotice?: string | null;
}

const PREVIEW_SENTENCES: Record<string, string> = {
  en: "In a quiet corner of the library, a story is waiting to be read aloud.",
};

const secondaryButton =
  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.06)] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:cursor-not-allowed disabled:opacity-45";

const quietButton =
  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-[hsl(var(--foreground)/0.72)] transition-colors hover:bg-[hsl(var(--foreground)/0.08)] hover:text-[hsl(var(--foreground))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))] disabled:cursor-not-allowed disabled:opacity-40";

const retryButton =
  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--foreground)/0.06)] px-2.5 text-xs font-medium text-[hsl(var(--foreground))] transition-colors hover:bg-[hsl(var(--foreground)/0.1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes >= 1e9) {
    const v = bytes / 1e9;
    return `${v >= 10 ? Math.round(v) : v.toFixed(1)} GB`;
  }
  if (bytes >= 1e6) {
    const v = bytes / 1e6;
    return `${v >= 10 ? Math.round(v) : v.toFixed(1)} MB`;
  }
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${Math.round(bytes)} B`;
}

function shortAccent(accent: string): string {
  const lower = accent.toLowerCase();
  if (lower === "united states" || lower === "us") return "US";
  if (lower === "united kingdom" || lower === "uk") return "UK";
  return accent;
}

function friendlyError(err: unknown): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message.trim()) return err.message;
  return "Something went wrong. Try again.";
}

function progressKey(kind: "runtime" | "voice", id: string): string {
  return kind === "runtime" ? "runtime" : `voice:${id}`;
}

function percentOf(p: TtsComponentProgress): number | null {
  if (p.phase === "extracting") return null;
  if (p.totalBytes > 0) {
    return Math.max(0, Math.min(100, Math.round((p.downloadedBytes / p.totalBytes) * 100)));
  }
  return null;
}

function ProgressBar({ percent, label }: { percent: number | null; label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[hsl(var(--foreground)/0.08)]"
    >
      <div
        className={cn(
          "h-full rounded-full bg-[hsl(var(--primary))] transition-[width] duration-150",
          percent == null && "animate-pulse",
        )}
        style={{ width: percent == null ? "35%" : `${Math.max(2, percent)}%` }}
      />
    </div>
  );
}

function InlineError({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <p role="alert" className="min-w-0 flex-1 text-xs text-[hsl(var(--destructive))]">
        {message}
      </p>
      {onRetry && (
        <button type="button" onClick={onRetry} className={retryButton}>
          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
          Retry
        </button>
      )}
    </div>
  );
}

/** Themed voice manager: runtime, curated voices, preview and cache. */
export function VoiceDialog({
  open,
  onOpenChange,
  theme,
  status,
  onStatusChange,
  highlight,
  activeVoiceId,
  readAloudActive = false,
  onUseVoice,
  documentNotice,
}: VoiceDialogProps) {
  const [localStatus, setLocalStatus] = useState<TtsStatus | null>(status);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, TtsComponentProgress>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [runtimeBusy, setRuntimeBusy] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState<Record<string, boolean>>({});
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheError, setCacheError] = useState<string | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [previewVoiceId, setPreviewVoiceId] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<{
    voiceId: string;
    message: string;
  } | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    setLocalStatus(status);
  }, [status]);

  const applyStatus = useCallback(
    (next: TtsStatus) => {
      setLocalStatus(next);
      onStatusChange(next);
    },
    [onStatusChange],
  );

  const refreshStatus = useCallback(async () => {
    setLoadError(null);
    try {
      const next = await api.ttsGetStatus();
      applyStatus(next);
    } catch (err) {
      setLoadError(friendlyError(err));
    }
  }, [applyStatus]);

  // Refresh on open, clear transient state.
  useEffect(() => {
    if (!open) return;
    setErrors({});
    setPreviewError(null);
    setCacheError(null);
    setLoadError(null);
    void refreshStatus();
  }, [open, refreshStatus]);

  // Download progress events.
  useEffect(() => {
    let disposed = false;
    let unlisten: UnlistenFn | undefined;
    listenTtsComponentProgress((p) => {
        if (disposed) return;
        const key = progressKey(p.kind, p.id);
        setProgress((prev) => ({ ...prev, [key]: p }));
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const stopPreview = useCallback(() => {
    const el = previewAudioRef.current;
    if (el) {
      el.onended = null;
      el.onerror = null;
      el.pause();
      el.removeAttribute("src");
      previewAudioRef.current = null;
    }
    setPreviewVoiceId(null);
  }, []);

  useEffect(() => {
    if (!open) stopPreview();
  }, [open, stopPreview]);

  useEffect(() => {
    return () => {
      const el = previewAudioRef.current;
      if (el) {
        el.onended = null;
        el.onerror = null;
        el.pause();
        el.removeAttribute("src");
        previewAudioRef.current = null;
      }
    };
  }, []);

  const clearError = (key: string) => {
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const downloadRuntime = useCallback(async () => {
    if (runtimeBusy) return;
    setRuntimeBusy(true);
    clearError("runtime");
    try {
      const next = await api.ttsPrepareRuntime();
      applyStatus(next);
      setProgress((prev) => {
        const copy = { ...prev };
        delete copy.runtime;
        return copy;
      });
    } catch (err) {
      setProgress((prev) => {
        const copy = { ...prev };
        delete copy.runtime;
        return copy;
      });
      setErrors((prev) => ({ ...prev, runtime: friendlyError(err) }));
    } finally {
      setRuntimeBusy(false);
    }
  }, [applyStatus, runtimeBusy]);

  const downloadVoice = useCallback(
    async (voiceId: string) => {
      if (voiceBusy[voiceId]) return;
      const key = `voice:${voiceId}`;
      setVoiceBusy((prev) => ({ ...prev, [voiceId]: true }));
      clearError(key);
      try {
        const next = await api.ttsDownloadVoice(voiceId);
        applyStatus(next);
        setProgress((prev) => {
          const copy = { ...prev };
          delete copy[key];
          return copy;
        });
      } catch (err) {
        setProgress((prev) => {
          const copy = { ...prev };
          delete copy[key];
          return copy;
        });
        setErrors((prev) => ({ ...prev, [key]: friendlyError(err) }));
      } finally {
        setVoiceBusy((prev) => ({ ...prev, [voiceId]: false }));
      }
    },
    [applyStatus, voiceBusy],
  );

  const removeVoice = useCallback(
    async (voiceId: string) => {
      if (removingId) return;
      const key = `remove:${voiceId}`;
      setRemovingId(voiceId);
      clearError(key);
      try {
        const next = await api.ttsRemoveVoice(voiceId);
        applyStatus(next);
        if (previewVoiceId === voiceId) stopPreview();
        setPreviewError((prev) => (prev?.voiceId === voiceId ? null : prev));
      } catch (err) {
        setErrors((prev) => ({ ...prev, [key]: friendlyError(err) }));
      } finally {
        setRemovingId(null);
      }
    },
    [applyStatus, previewVoiceId, removingId, stopPreview],
  );

  const clearCache = useCallback(async () => {
    if (cacheBusy) return;
    setCacheBusy(true);
    setCacheError(null);
    try {
      const next = await api.ttsClearCache();
      applyStatus(next);
    } catch (err) {
      setCacheError(friendlyError(err));
    } finally {
      setCacheBusy(false);
    }
  }, [applyStatus, cacheBusy]);

  const preview = useCallback(
    async (voice: TtsVoiceStatus) => {
      if (previewVoiceId === voice.id && previewAudioRef.current) {
        stopPreview();
        return;
      }
      setPreviewError(null);
      if (previewLoadingId) stopPreview();
      setPreviewLoadingId(voice.id);
      const previous = previewAudioRef.current;
      if (previous) {
        previous.onended = null;
        previous.onerror = null;
        previous.pause();
        previous.removeAttribute("src");
        previewAudioRef.current = null;
      }
      setPreviewVoiceId(null);
      try {
        const lang = voice.languageTag.split(/[-_]/)[0] || "en";
        const sample = PREVIEW_SENTENCES[lang] ?? PREVIEW_SENTENCES.en;
        const audio = await api.ttsSynthesize(sample, lang, voice.id);
        if (!openRef.current) return;
        const el = new Audio(assetUrl(audio.filePath));
        previewAudioRef.current = el;
        setPreviewVoiceId(voice.id);
        el.onended = () => {
          if (previewAudioRef.current === el) {
            previewAudioRef.current = null;
            setPreviewVoiceId(null);
          }
        };
        el.onerror = () => {
          if (previewAudioRef.current === el) {
            previewAudioRef.current = null;
            setPreviewVoiceId(null);
            setPreviewError({
              voiceId: voice.id,
              message: "The preview audio could not be played.",
            });
          }
        };
        await el.play();
      } catch (err) {
        if (openRef.current) {
          setPreviewVoiceId(null);
          setPreviewError({ voiceId: voice.id, message: friendlyError(err) });
        }
      } finally {
        setPreviewLoadingId((cur) => (cur === voice.id ? null : cur));
      }
    },
    [previewLoadingId, previewVoiceId, stopPreview],
  );

  const runtime = localStatus?.runtime ?? null;
  const voices = localStatus?.voices ?? [];
  const runtimeInstalled = runtime?.installed ?? false;
  const installedVoiceCount = voices.filter((v) => v.installed).length;

  const accentGroups = useMemo(() => {
    const groups: Array<{ accent: string; voices: TtsVoiceStatus[] }> = [];
    for (const voice of voices) {
      let group = groups.find((g) => g.accent === voice.accent);
      if (!group) {
        group = { accent: voice.accent, voices: [] };
        groups.push(group);
      }
      group.voices.push(voice);
    }
    return groups;
  }, [voices]);

  const runtimeProgress = progress.runtime;
  const runtimeDownloading =
    runtimeBusy || runtimeProgress?.phase === "downloading" || runtimeProgress?.phase === "extracting";
  const runtimePercent = runtimeProgress ? percentOf(runtimeProgress) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange} theme={theme}>
      <DialogContent
        onClose={() => onOpenChange(false)}
        className="flex max-h-[86vh] max-w-2xl flex-col overflow-hidden p-0"
      >
        <div className="flex min-h-0 flex-col">
          <div className="px-6 pb-2 pt-6">
            <DialogHeader className="mb-2">
              <DialogTitle>Manage voices</DialogTitle>
              <DialogDescription>
                Read aloud runs on this device. Download the engine and voices once, then it
                works offline.
              </DialogDescription>
            </DialogHeader>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-6">
            {documentNotice && (
              <p
                role="alert"
                className="rounded-lg border border-[hsl(var(--destructive)/0.35)] px-3 py-2 text-xs text-[hsl(var(--destructive))]"
              >
                {documentNotice}
              </p>
            )}

            {loadError && !localStatus ? (
              <div className="rounded-xl border border-[hsl(var(--border))] p-4">
                <InlineError message={loadError} onRetry={() => void refreshStatus()} />
              </div>
            ) : !localStatus ? (
              <div className="flex items-center gap-2 rounded-xl border border-[hsl(var(--border))] p-4 text-xs text-[hsl(var(--muted-foreground))]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Checking installed voices…
              </div>
            ) : (
              <>
                {/* Runtime: an installed engine is a quiet dependency, not a pick. */}
                {runtime?.installed ? (
                  <p className="flex flex-wrap items-center gap-x-2 px-1 text-xs text-[hsl(var(--muted-foreground))]">
                    <span>
                      Local speech engine ready · {formatBytes(runtime.installedBytes)}
                    </span>
                    {highlight?.kind === "runtime" && (
                      <span className="text-[hsl(var(--foreground)/0.7)]">Downloaded</span>
                    )}
                  </p>
                ) : (
                  <section
                    aria-label="Local speech engine"
                    className={cn(
                      "rounded-xl border p-3",
                      highlight?.kind === "runtime"
                        ? "border-[hsl(var(--primary)/0.55)] bg-[hsl(var(--primary)/0.07)]"
                        : "border-[hsl(var(--border))]",
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-[hsl(var(--foreground))]">
                          Piper runtime
                        </p>
                        <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                          {runtime
                            ? `Not installed · about ${formatBytes(runtime.installedBytes)} on disk`
                            : "Not installed"}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void downloadRuntime()}
                        disabled={runtimeDownloading}
                        className={secondaryButton}
                      >
                        {runtimeDownloading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                        ) : (
                          <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                        )}
                        {runtimeDownloading ? "Downloading" : "Download"}
                      </button>
                    </div>
                    {runtimeDownloading && (
                      <>
                        <ProgressBar percent={runtimePercent} label="Piper runtime download progress" />
                        <p className="mt-1.5 text-[11px] text-[hsl(var(--muted-foreground))]">
                          {runtimeProgress?.phase === "extracting"
                            ? "Extracting…"
                            : runtimePercent != null
                              ? `Downloading ${runtimePercent}%`
                              : "Starting download…"}
                        </p>
                      </>
                    )}
                    {errors.runtime && (
                      <InlineError
                        message={errors.runtime}
                        onRetry={() => void downloadRuntime()}
                      />
                    )}
                  </section>
                )}

                {installedVoiceCount === 0 && (
                  <p className="px-1 text-xs text-[hsl(var(--muted-foreground))]">
                    {runtimeInstalled
                      ? "Download a voice to start reading aloud."
                      : "Download the engine, then choose a voice."}
                  </p>
                )}

                {/* Voices grouped by accent */}
                {accentGroups.map((group) => (
                  <section
                    key={group.accent}
                    aria-label={`${group.accent} voices`}
                    className="space-y-2"
                  >
                    <h3 className="px-1 text-[11px] font-medium text-[hsl(var(--muted-foreground))]">
                      {group.accent}
                    </h3>
                    {group.voices.map((voice) => {
                      const key = `voice:${voice.id}`;
                      const prog = progress[key];
                      const downloading =
                        !!voiceBusy[voice.id] ||
                        prog?.phase === "downloading" ||
                        prog?.phase === "extracting";
                      const percent = prog ? percentOf(prog) : null;
                      const highlighted =
                        highlight?.kind === "voice" && highlight.id === voice.id;
                      const isActive = readAloudActive && activeVoiceId === voice.id;
                      const isPreviewPlaying = previewVoiceId === voice.id;
                      const isPreviewLoading = previewLoadingId === voice.id;
                      const removeError = errors[`remove:${voice.id}`];
                      return (
                        <div
                          key={voice.id}
                          className={cn(
                            "rounded-xl border p-3",
                            highlighted
                              ? "border-[hsl(var(--primary)/0.55)] bg-[hsl(var(--primary)/0.07)]"
                              : "border-[hsl(var(--border))]",
                          )}
                        >
                          <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <p className="truncate text-sm font-medium text-[hsl(var(--foreground))]">
                                  {voice.name}
                                </p>
                                {isActive && (
                                  <span className="shrink-0 rounded bg-[hsl(var(--primary)/0.18)] px-1.5 py-0.5 text-[10px] font-medium text-[hsl(var(--foreground))]">
                                    Reading aloud
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                                {voice.languageName}, {shortAccent(voice.accent)} ·{" "}
                                {voice.quality} quality · {formatBytes(voice.downloadBytes)}
                              </p>
                              <p className="mt-1 text-[11px] text-[hsl(var(--muted-foreground))]">
                                {voice.installed
                                  ? "Installed"
                                  : downloading
                                    ? prog?.phase === "extracting"
                                      ? "Extracting…"
                                      : percent != null
                                        ? `Downloading ${percent}%`
                                        : "Starting download…"
                                    : "Not installed"}
                              </p>
                            </div>
                            <div className="flex shrink-0 flex-wrap items-center gap-1">
                              {voice.installed && (
                                <button
                                  type="button"
                                  onClick={() => void preview(voice)}
                                  disabled={
                                    !runtimeInstalled || isPreviewLoading
                                  }
                                  aria-label={
                                    isPreviewPlaying
                                      ? `Stop preview of ${voice.name}`
                                      : `Preview ${voice.name}`
                                  }
                                  className={quietButton}
                                >
                                  {isPreviewLoading ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                                  ) : isPreviewPlaying ? (
                                    <Square className="h-3 w-3" strokeWidth={2} />
                                  ) : (
                                    <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                                  )}
                                  {isPreviewPlaying ? "Stop" : "Preview"}
                                </button>
                              )}
                              {voice.installed && onUseVoice && (
                                <button
                                  type="button"
                                  onClick={() => onUseVoice(voice.id)}
                                  className={secondaryButton}
                                >
                                  Use
                                </button>
                              )}
                              {voice.installed && (
                                <button
                                  type="button"
                                  onClick={() => void removeVoice(voice.id)}
                                  disabled={removingId === voice.id}
                                  aria-label={`Remove ${voice.name}`}
                                  className={quietButton}
                                >
                                  {removingId === voice.id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                                  )}
                                  Remove
                                </button>
                              )}
                              {!voice.installed && (
                                <button
                                  type="button"
                                  onClick={() => void downloadVoice(voice.id)}
                                  disabled={downloading}
                                  className={secondaryButton}
                                >
                                  {downloading ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                                  ) : (
                                    <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                                  )}
                                  {downloading ? "Downloading" : "Download"}
                                </button>
                              )}
                            </div>
                          </div>
                          {downloading && !voice.installed && (
                            <ProgressBar percent={percent} label={`${voice.name} download progress`} />
                          )}
                          {errors[key] && (
                            <InlineError
                              message={errors[key]}
                              onRetry={() => void downloadVoice(voice.id)}
                            />
                          )}
                          {previewError?.voiceId === voice.id && (
                            <InlineError
                              message={previewError.message}
                              onRetry={() => {
                                setPreviewError(null);
                                void preview(voice);
                              }}
                            />
                          )}
                          {removeError && (
                            <InlineError
                              message={removeError}
                              onRetry={() => void removeVoice(voice.id)}
                            />
                          )}
                        </div>
                      );
                    })}
                  </section>
                ))}

                {/* Cache */}
                <section
                  aria-label="Speech cache"
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-[hsl(var(--border))] p-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-[hsl(var(--foreground))]">Cache</p>
                    <p className="mt-0.5 text-xs text-[hsl(var(--muted-foreground))]">
                      {formatBytes(localStatus.cacheBytes)} of{" "}
                      {formatBytes(localStatus.cacheLimitBytes)} · least recently used
                      sentences are removed automatically
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void clearCache()}
                    disabled={cacheBusy || localStatus.cacheBytes <= 0}
                    className={quietButton}
                  >
                    {cacheBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />}
                    Clear cache
                  </button>
                  {cacheError && (
                    <div className="w-full">
                      <InlineError message={cacheError} onRetry={() => void clearCache()} />
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
