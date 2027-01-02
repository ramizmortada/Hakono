import { PlaySquare } from "lucide-react";
import { APP_NAME } from "@/lib/branding";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { DetectedPlayer } from "@/types";
import type {
  SettingsDraft,
  SettingsDraftUpdate,
} from "./settingsDraft";

type LibraryPlaybackDraft = Pick<
  SettingsDraft,
  | "playerMode"
  | "playerPath"
  | "autoApplyFolderPosters"
  | "showMoodFilter"
  | "autoNotifyUpNext"
  | "mpvAudioPassthrough"
  | "mpvHdrMode"
  | "mpvCacheMb"
>;

/** Select values for the stream buffer preset; custom shows the MB input. */
function cachePresetOf(mb: number): "default" | "low" | "high" | "max" | "custom" {
  if (mb === 150) return "default";
  if (mb === 50) return "low";
  if (mb === 500) return "high";
  if (mb === 1024) return "max";
  return "custom";
}

export interface LibraryPlaybackStartup {
  enabled: boolean;
  toggling: boolean;
  onToggle: () => void | Promise<void>;
}

export interface LibraryPlaybackSectionProps {
  playback: LibraryPlaybackDraft;
  update: (update: SettingsDraftUpdate) => void;
  detectedPlayers: DetectedPlayer[];
  onPickPlayer: () => void;
  launchAtStartup: LibraryPlaybackStartup;
}

/** Playback settings section: player choice and playback toggles. */
export function LibraryPlaybackSection({
  playback,
  update,
  detectedPlayers,
  onPickPlayer,
  launchAtStartup,
}: LibraryPlaybackSectionProps) {
  const {
    playerMode,
    playerPath,
    autoApplyFolderPosters,
    showMoodFilter,
    autoNotifyUpNext,
    mpvAudioPassthrough,
    mpvHdrMode,
    mpvCacheMb,
  } = playback;
  const cachePreset = cachePresetOf(mpvCacheMb);

  return (
      <div id="settings-playback" className="scroll-mt-6 space-y-6">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
              <PlaySquare className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
              Playback
            </h2>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Default video player and playback options.
            </p>
          </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <PlaySquare className="h-4 w-4 text-[hsl(var(--muted-foreground))]" strokeWidth={1.5} />
            Video Player
          </label>
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={playerMode === "builtin" ? "default" : "outline"}
              onClick={() => update({ playerMode: "builtin" })}
            >
              Built-in
              <span
                className={
                  playerMode === "builtin"
                    ? "ml-0.5 rounded bg-[hsl(var(--primary))]/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
                    : "ml-0.5 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[hsl(var(--muted-foreground))]"
                }
              >
                Beta
              </span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={playerMode === "external" && playerPath === "" ? "default" : "outline"}
              onClick={() => {
                update({ playerPath: "", playerMode: "external" });
              }}
            >
              System Default
            </Button>
            {detectedPlayers.map((p) => (
              <Button
                key={p.path}
                type="button"
                size="sm"
                variant={
                  playerMode === "external" && playerPath === p.path ? "default" : "outline"
                }
                onClick={() => {
                  update({ playerPath: p.path, playerMode: "external" });
                }}
              >
                {p.name}
              </Button>
            ))}
          </div>
          <div className="flex gap-2">
            <Input
              value={playerPath}
              onChange={(e) => {
                update({ playerPath: e.target.value, playerMode: "external" });
              }}
              placeholder="Leave empty for Windows default player, or browse for an .exe..."
              className={playerMode === "builtin" ? "opacity-60" : undefined}
            />
            <Button type="button" variant="outline" onClick={onPickPlayer}>
              Browse...
            </Button>
          </div>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            {playerMode === "builtin"
              ? `Videos and streams open in ${APP_NAME}'s own player window. The external player above is only used as a fallback.`
              : "Leave empty to open videos with your system default player, or pick an installed player above."}
          </p>
        </div>

        <div className="space-y-3 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5">
          <div className="space-y-0.5">
            <h3 className="text-sm font-medium">Video &amp; Audio</h3>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              mpv power controls for the built-in player. Audio passthrough and stream
              buffer changes apply immediately to an open player; HDR mode applies on
              next playback.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-[hsl(var(--foreground))]">
                HDR / Dolby Vision handling
              </span>
              <Select
                size="sm"
                value={mpvHdrMode}
                onChange={(e) =>
                  update({
                    mpvHdrMode: e.target.value as
                      | "compat"
                      | "hdr_passthrough"
                      | "tone_map_sdr",
                  })
                }
                className="w-full"
              >
                <option value="compat">Compatible (default)</option>
                <option value="hdr_passthrough">Pass HDR to display</option>
                <option value="tone_map_sdr">Tone-map to SDR</option>
              </Select>
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                Compatible keeps the standard output chain. Pass HDR needs an HDR
                display with HDR enabled; Tone-map to SDR is for HDR files on SDR
                screens. Applies on next playback.
              </p>
            </div>
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-[hsl(var(--foreground))]">
                Stream buffer
              </span>
              <div className="flex items-center gap-2">
                <Select
                  size="sm"
                  value={cachePreset}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value === "custom") {
                      // Pick a non-preset budget so the custom MB field appears.
                      update({ mpvCacheMb: cachePreset === "custom" ? mpvCacheMb : 200 });
                      return;
                    }
                    const next =
                      value === "low" ? 50 : value === "high" ? 500 : value === "max" ? 1024 : 150;
                    update({ mpvCacheMb: next });
                  }}
                  className="w-40"
                >
                  <option value="default">Default (150 MB)</option>
                  <option value="low">Low (50 MB)</option>
                  <option value="high">High (500 MB)</option>
                  <option value="max">Max (1024 MB)</option>
                  <option value="custom">Custom</option>
                </Select>
                {cachePreset === "custom" && (
                  <div className="flex items-center gap-1.5">
                    <Input
                      type="number"
                      inputSize="sm"
                      min={16}
                      max={4096}
                      value={mpvCacheMb}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        if (!Number.isFinite(next)) return;
                        update({
                          mpvCacheMb: Math.max(16, Math.min(4096, Math.round(next))),
                        });
                      }}
                      className="w-24"
                    />
                    <span className="text-[11px] text-[hsl(var(--muted-foreground))]">MB</span>
                  </div>
                )}
              </div>
              <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
                Cache budget for slow torrent streams (16–4096 MB). The default matches
                mpv; local files are unaffected and changes apply immediately.
              </p>
            </div>
          </div>
          <label className="flex cursor-pointer items-start gap-2 border-t border-[hsl(var(--border))] pt-3 text-xs text-[hsl(var(--foreground))]">
            <input
              type="checkbox"
              checked={mpvAudioPassthrough}
              onChange={(e) => update({ mpvAudioPassthrough: e.target.checked })}
              className="mt-0.5 h-3.5 w-3.5 accent-[hsl(var(--primary))]"
            />
            <span>
              Audio passthrough (AC3 / EAC3 / DTS / TrueHD)
              <span className="mt-0.5 block text-[11px] text-[hsl(var(--muted-foreground))]">
                Sends supported surround formats to your receiver as bitstreams. The
                receiver and EDID must support the format; mpv falls back to decoding
                per track otherwise.
              </span>
            </span>
          </label>
        </div>

        <div
          role="switch"
          aria-checked={autoApplyFolderPosters}
          tabIndex={0}
          onClick={() => update((draft) => ({ autoApplyFolderPosters: !draft.autoApplyFolderPosters }))}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              update((draft) => ({ autoApplyFolderPosters: !draft.autoApplyFolderPosters }));
            }
          }}
          className="flex items-center justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5 cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-sm font-medium">
              Automatically apply TMDB posters to Windows folders
            </div>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              During scanning, matching, or changing a poster, saves an HD poster.jpg and renders up to 1024px folder thumbnails in Windows Explorer (falling back to a 256×256 poster.ico if needed).
            </p>
          </div>
          <span
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              autoApplyFolderPosters
                ? "bg-[hsl(var(--primary))]"
                : "bg-zinc-700"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                autoApplyFolderPosters ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </span>
        </div>

        <div
          role="switch"
          aria-checked={showMoodFilter}
          tabIndex={0}
          onClick={() => update((draft) => ({ showMoodFilter: !draft.showMoodFilter }))}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              update((draft) => ({ showMoodFilter: !draft.showMoodFilter }));
            }
          }}
          className="flex items-center justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5 cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-sm font-medium">
              Show Mood Filter
            </div>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Optional legacy 4-mood filter (Light, Heavy, Intense, Curious). Off by default in favor of 5-tier ratings and Custom Lists.
            </p>
          </div>
          <span
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              showMoodFilter
                ? "bg-[hsl(var(--primary))]"
                : "bg-zinc-700"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                showMoodFilter ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </span>
        </div>

        <div
          role="switch"
          aria-checked={autoNotifyUpNext}
          tabIndex={0}
          onClick={() => update((draft) => ({ autoNotifyUpNext: !draft.autoNotifyUpNext }))}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              update((draft) => ({ autoNotifyUpNext: !draft.autoNotifyUpNext }));
            }
          }}
          className="flex items-center justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5 cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-sm font-medium">
              Auto-notify when priority is Up Next
            </div>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Automatically add titles marked as Up Next priority to Notifying release alerts.
            </p>
          </div>
          <span
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              autoNotifyUpNext
                ? "bg-[hsl(var(--primary))]"
                : "bg-zinc-700"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                autoNotifyUpNext ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </span>
        </div>

        <div
          role="switch"
          aria-checked={launchAtStartup.enabled}
          tabIndex={0}
          onClick={async () => {
            await launchAtStartup.onToggle();
          }}
          onKeyDown={async (e) => {
            if ((e.key === "Enter" || e.key === " ") && !launchAtStartup.toggling) {
              e.preventDefault();
              await launchAtStartup.onToggle();
            }
          }}
          className="flex items-center justify-between gap-4 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3.5 cursor-pointer"
        >
          <div className="space-y-0.5">
            <div className="text-sm font-medium">
              Open {APP_NAME} at Windows startup
            </div>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              Automatically start {APP_NAME} when you sign in to Windows so background release checks can send desktop notifications.
            </p>
          </div>
          <span
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
              launchAtStartup.enabled ? "bg-[hsl(var(--primary))]" : "bg-zinc-700"
            } ${launchAtStartup.toggling ? "opacity-50" : ""}`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                launchAtStartup.enabled ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </span>
        </div>
        </div>
  );
}
