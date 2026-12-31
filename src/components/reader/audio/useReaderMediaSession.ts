import { useEffect, useRef } from "react";

export interface UseReaderMediaSessionOptions {
  /** Active while a playable audio source exists for this book. */
  enabled: boolean;
  /** Book title. */
  title: string;
  /** Part/chapter line shown as the album. */
  album?: string | null;
  playing: boolean;
  position: number;
  duration: number | null;
  rate: number;
  onPlay: () => void;
  onPause: () => void;
  onSeekTo: (seconds: number) => void;
  onSeekBy: (deltaSeconds: number) => void;
}

function getMediaSession(): MediaSession | null {
  try {
    if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
      return navigator.mediaSession ?? null;
    }
  } catch {
    // Unsupported WebView: media keys simply stay unbound.
  }
  return null;
}

/**
 * Best-effort MediaSession integration (metadata + play/pause/seek handlers)
 * so hardware media keys work while the reader window is focused. Every call
 * is guarded: unsupported actions or APIs fail silently.
 */
export function useReaderMediaSession({
  enabled,
  title,
  album,
  playing,
  position,
  duration,
  rate,
  onPlay,
  onPause,
  onSeekTo,
  onSeekBy,
}: UseReaderMediaSessionOptions) {
  // Handlers live in a ref so action handlers are registered once per enable
  // and never close over stale engine callbacks.
  const handlersRef = useRef({ onPlay, onPause, onSeekTo, onSeekBy });
  handlersRef.current = { onPlay, onPause, onSeekTo, onSeekBy };

  useEffect(() => {
    if (!enabled) return;
    const session = getMediaSession();
    if (!session) return;
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        session.setActionHandler(action, handler);
      } catch {
        // Action not supported by this WebView.
      }
    };
    set("play", () => handlersRef.current.onPlay());
    set("pause", () => handlersRef.current.onPause());
    set("seekto", (details) => {
      if (typeof details.seekTime === "number") handlersRef.current.onSeekTo(details.seekTime);
    });
    set("seekbackward", (details) =>
      handlersRef.current.onSeekBy(-(details.seekOffset ?? 10)),
    );
    set("seekforward", (details) => handlersRef.current.onSeekBy(details.seekOffset ?? 10));

    return () => {
      const actions: MediaSessionAction[] = [
        "play",
        "pause",
        "seekto",
        "seekbackward",
        "seekforward",
      ];
      for (const action of actions) set(action, null);
    };
  }, [enabled]);

  useEffect(() => {
    const session = getMediaSession();
    if (!session) return;
    try {
      session.playbackState = enabled ? (playing ? "playing" : "paused") : "none";
    } catch {
      // ignore
    }
  }, [enabled, playing]);

  useEffect(() => {
    if (!enabled) return;
    const session = getMediaSession();
    if (!session) return;
    try {
      if (typeof MediaMetadata === "undefined") return;
      session.metadata = new MediaMetadata({
        title,
        album: album ?? undefined,
      });
    } catch {
      // ignore
    }
  }, [enabled, title, album]);

  useEffect(() => {
    if (!enabled) return;
    const session = getMediaSession();
    if (!session) return;
    const dur =
      duration != null && Number.isFinite(duration) && duration > 0 ? duration : null;
    if (dur == null || !Number.isFinite(position)) return;
    const playbackRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
    try {
      session.setPositionState({
        duration: dur,
        playbackRate,
        position: Math.min(dur, Math.max(0, position)),
      });
    } catch {
      // ignore
    }
  }, [enabled, position, duration, rate]);

  useEffect(() => {
    if (!enabled) return;
    return () => {
      const session = getMediaSession();
      if (!session) return;
      try {
        session.metadata = null;
        session.playbackState = "none";
      } catch {
        // ignore
      }
    };
  }, [enabled]);
}
