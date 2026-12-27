import {
  PLAYER_ACTIONS,
  bindingLabel,
  type Keymap,
  type PlayerActionId,
} from "@/lib/player/shortcuts";

const DISPLAY_ORDER: readonly PlayerActionId[] = [
  "play-pause",
  "stop",
  "seek-back-1",
  "seek-forward-1",
  "seek-back-10",
  "seek-forward-10",
  "seek-back-30",
  "seek-forward-30",
  "seek-back-60",
  "seek-forward-60",
  "frame-step-back",
  "frame-step-forward",
  "volume-up",
  "volume-down",
  "toggle-mute",
  "toggle-fullscreen",
  "cycle-subtitles",
  "toggle-audio-menu",
  "take-screenshot",
  "set-clip-start",
  "set-clip-end",
  "next-episode",
  "prev-episode",
  "show-shortcuts",
];
import {
  PLAYER_MOUSE_GESTURES,
  mouseActionLabel,
  type MouseKeymap,
} from "@/lib/player/mouse";

interface ShortcutSheetProps {
  /** Effective keymap (defaults + overrides) currently used by the player. */
  keymap: Keymap;
  /** Effective mouse & wheel mapping (defaults + overrides). */
  mouseKeymap: MouseKeymap;
}

/**
 * Shortcuts panel body (D3, moved from a full-stage sheet into the docked
 * Shortcuts panel in E3). Lists every player action with its current binding,
 * including any remapping made in Settings, followed by the mouse & wheel
 * mapping (E1).
 */
export default function ShortcutSheet({ keymap, mouseKeymap }: ShortcutSheetProps) {
  return (
    <div className="flex min-h-full w-full flex-col">
      <h2 className="mb-2 text-[13px] font-medium text-zinc-100">Keyboard</h2>
      <ul className="grid grid-cols-1 gap-x-6">
        {[...PLAYER_ACTIONS]
          .sort((a, b) => {
            const ia = DISPLAY_ORDER.indexOf(a.id);
            const ib = DISPLAY_ORDER.indexOf(b.id);
            return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
          })
          .map((action) => {
          const binding = keymap[action.id];
          return (
            <li
              key={action.id}
              className="flex items-center justify-between gap-3 border-b border-white/5 py-2 last:border-b-0"
            >
              <span className="min-w-0">
                <span className="block truncate text-[13px] text-zinc-100">
                  {action.label}
                </span>
                <span className="block truncate text-[11px] text-zinc-500">
                  {action.hint}
                </span>
              </span>
              <kbd
                className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium tabular-nums ${
                  binding
                    ? "border-white/10 bg-white/[0.06] text-zinc-100"
                    : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                }`}
              >
                {binding ? bindingLabel(binding) : "Unbound"}
              </kbd>
            </li>
          );
        })}
      </ul>

      <h2 className="mb-2 mt-5 text-[13px] font-medium text-zinc-100">Mouse &amp; wheel</h2>
      <ul className="grid grid-cols-1 gap-x-6">
        {PLAYER_MOUSE_GESTURES.map((gesture) => (
          <li
            key={gesture.id}
            className="flex items-center justify-between gap-3 border-b border-white/5 py-2 last:border-b-0"
          >
            <span className="min-w-0 truncate text-[13px] text-zinc-100">
              {gesture.label}
            </span>
            <span
              className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                mouseKeymap[gesture.id] === "nothing"
                  ? "border-white/5 bg-white/[0.03] text-zinc-500"
                  : "border-white/10 bg-white/[0.06] text-zinc-100"
              }`}
            >
              {mouseActionLabel(mouseKeymap[gesture.id])}
            </span>
          </li>
        ))}
      </ul>

      <p className="mt-4 text-[11px] text-zinc-500">
        {keymap["show-shortcuts"]
          ? `${bindingLabel(keymap["show-shortcuts"])} or ?`
          : "?"}{" "}
        opens and closes this panel · Esc closes panels · Change keys and mouse buttons in
        Settings → Controls
      </p>
    </div>
  );
}
