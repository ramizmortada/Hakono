# Reader Audio Dock + Audiobook Listen Mode - Phase 1 Plan

Status: **Phase 1 implemented (steps 1-10 code complete; manual acceptance pending)**. Automated checks green: `npx tsc --noEmit`, `npx vite build`, `npm run check:reader-audio` (93 checks), `cargo test --lib` (286 tests). The manual acceptance script in §5 still needs a run in a real Tauri window with audio files. Parent document: [reader-audio-roadmap.md](./reader-audio-roadmap.md).

Goal: a book open in the reader window can play its attached audiobook (single file or multipart folder) while the text stays readable, with one shared bottom dock that Phase 2's TTS will reuse.

Out of scope for Phase 1: TTS and voice downloads, online voices, feature-pack toggles and installer slimming (`books` capability), word-level sync with human narration, mpv mini-player, OCR/PDF changes, cover extraction from audio tags.

Assumed runtime: bundled `ffmpeg.exe` (already an externalBin; `scripts/fetch-ffmpeg.mjs`) for metadata/chapters, WebView2 HTML5 `<audio>` for playback, Tauri asset protocol via `convertFileSrc` (already used by `assetUrl()` in `src/lib/api.ts`).

---

## 1. Definition of done

A user can:

1. Open an audiobook-only book (`m4b`/`mp3`/`m4a`/`opus`/`flac`) from the library and get the same reader window in **Listen** mode: no text pane, chapters sidebar showing audio chapters (or parts), dock expanded.
2. Open a book that has both an ebook and an audiobook, press **Listen** / pick the audiobook in the dock source selector, and see the ebook stay on screen while the audio plays.
3. Pick any part of a multipart audiobook; parts play back-to-back with one continuous seek bar and correct per-part timing.
4. See embedded chapters (m4b) in the chapters sidebar / dock chapter select and jump to them; if a file has no embedded chapters, see one entry per part.
5. Change speed (0.75x-2x) and volume; speed persists per book.
6. Pause, seek, switch parts, close the window, and reopen the book later to resume near the previous position, per audio file, without affecting text reading progress.
7. Control playback with mouse, keyboard when the dock is focused, and media keys where available.
8. Use everything in light and dark themes with existing reader tokens, themed dialogs only, no tooltips, left chapters sidebar and right search sidebar independent.
9. Run all existing checks green, plus new Rust tests and a pure-logic check script.

Non-goals for this phase: syncing audio position to a word in the text, downloading anything, streaming from the network, gapless playback between parts (a tiny gap is acceptable), background playback after closing the window.

---

## 2. UX specification

### 2.1 Modes and entry points

- The library's existing **Read / Open in reader** action for a book passes the selected file path to `open_book_reader_window` (unchanged). Download/book import flows are untouched.
- Opening a text file -> existing reader, dock collapsed/hidden unless the book has attached audio files (then the dock header is shown collapsed with the source selector visible? See 2.3).
- Opening an audio file -> reader window, **Listen mode**: text pane unmounted, chapters sidebar lists audio chapters for the selected part, dock expanded.
- If the window was opened with a text file and the book has audio files, the dock appears (collapsed) with the source selector offering the audio parts. Starting playback does not touch the text pane.
- If the window was opened with an audio file and the book also has ebook files, the source selector offers those ebook files as **Text** sources; picking one loads the document in the text pane while audio keeps playing (no reload, no audio interruption).

### 2.2 Window layout

```
+---------------------------------------------------------------+
| ReaderHeader (existing: title, view controls, theme, close)   |
+-----------+-----------------------------------+---------------+
| Chapters  |                                   | Search        |
| sidebar   |  Text pane (optional)             | sidebar       |
| (left)    |  PDF / reflow / EPUB / TXT        | (right)       |
| or audio  |                                   |               |
| chapters  |                                   |               |
+-----------+-----------------------------------+---------------+
| [ Audio dock: source | chapter | transport | times | speed ]  |
+---------------------------------------------------------------+
```

- Listen mode (no text) collapses the middle: chapters sidebar + main area showing a simple audio "now playing" panel (part title, chapter title, large time) instead of the text pane. Search sidebar, font controls, and text-only view modes are hidden in Listen mode.
- Dock is a normal flow element at the bottom of the window (not an overlay), so panels and text never sit under it. Collapsing it leaves a slim header strip with play/pause and source label.
- Dock collapsed state persists in reader prefs (`audioDockCollapsed`, null until the user toggles it once; default collapsed when opened from a text file). The dock is content-sized; no separate height pref was added in Phase 1.

### 2.3 Dock anatomy

Two rows, all labels via accessible names (`aria-label`), no `title` attributes:

- **Row 1 (identity):** source selector (when >1 source exists) showing `Audiobook - <file name>` / `Text - <file name>`; part selector when the audiobook has multiple files; current chapter label.
- **Row 2 (transport):** skip back (15 s or previous chapter; long-press/menu toggles? keep single behavior: previous chapter, or 15 s when no chapters), play/pause, skip forward (next chapter / 30 s), seek bar with chapter tick marks, elapsed / total time, speed menu (0.75, 1, 1.25, 1.5, 1.75, 2), volume/mute, collapse toggle.
- **States:** hidden (no audio on the book), collapsed strip, loading metadata, ready, buffering (subtle), error (inline message in the dock with Retry, themed), no chapters (part-only list), finished (button switches to "Play from start" or "Replay part").

The dock exposes a transport API that Phase 2 TTS implements, so the rows and controls stay identical:

```ts
interface ReaderAudioSource {
  kind: "audiobook" | "tts";
  id: string;                       // book audio source id or voice id for tts
  label: string;
  duration: number | null;
  position: number;                 // seconds (tts: derived from sentence timeline)
  playing: boolean;
  rate: number;
  chapters: AudioChapter[];         // may be empty
  play(): void; pause(): void;
  seek(seconds: number): void;
  seekChapter(delta: -1 | 1): void;
  setRate(rate: number): void;
}
```

The dock component receives the active `ReaderAudioSource` plus a source list; it does not know whether the source is an `<audio>` element or the TTS engine.

### 2.4 Chapters sidebar and chapter select

- When a document is loaded, the left chapters sidebar stays document-only (existing behavior). Audio chapter jumping lives in the dock's chapter select and in seek-bar ticks, so the two chapter lists never fight over one sidebar.
- In Listen mode (no document), the left chapters sidebar shows audio chapters for all parts, grouped by part; clicking jumps across parts if needed. Custom bookmarks remain hidden in Listen mode (they are page-based).
- Chapter source: embedded chapters from ffmetadata when present; otherwise synthesize `Part N` entries at part boundaries.

### 2.5 Keyboard and media keys

- Reader keyboard shortcuts that already exist keep priority. Audio additions only fire when focus is inside the dock: Space = play/pause, ArrowLeft/ArrowRight = seek -/+10 s (or chapter minus/plus with modifiers), ArrowUp/ArrowDown = volume.
- Global (document-level) shortcut: `Ctrl+Alt+Space` toggles audio when the reader window has focus; never plain Space or arrows while text is focused.
- `navigator.mediaSession` metadata (title = book title, album = part/chapter, artist = author if known) and play/pause/seek handlers when the WebView2 version supports it; failure is silent.
- Media keys work only while the reader window is focused in Phase 1 (background mini-player is deferred).

### 2.6 Persistence and resume

- `book_audio_progress` stores per (media_item_id, file_path): `position_secs`, `duration_secs`, `playback_rate`, `finished`, `updated_at`.
- Save: every 5 s while playing, on pause, seek, part switch, source switch, and window close. Frontend sends throttled writes; Rust clamps values.
- Resume rule (in a pure Rust helper with tests): if `finished` or position < 3 s or within 30 s of the end -> start at 0 (and leave `finished` true until playback restarts); otherwise start at saved position. Starting playback clears `finished`.
- Auto-mark finished when position reaches the end tail (last 30 s or EOF) of the **last part**; finishing an intermediate part just advances to the next part. No automatic tracking/status changes (books have no "watched" semantics in Phase 1).
- Playback rate saved per book (all parts share the last rate).
- On startup the dock shows the last used part for that book (the part with the most recent progress row; default first part sorted).

---

## 3. Technical design

### 3.1 Data model (migration)

Append to the idempotent block in `open_and_migrate` (`src-tauri/src/db/migrations.rs`):

```sql
CREATE TABLE IF NOT EXISTS book_audio_progress (
    media_item_id INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    position_secs REAL NOT NULL DEFAULT 0,
    duration_secs REAL,
    playback_rate REAL NOT NULL DEFAULT 1.0,
    finished INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (media_item_id, file_path),
    FOREIGN KEY (media_item_id) REFERENCES media_items(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS book_audio_metadata (
    file_path TEXT PRIMARY KEY,
    duration_ms INTEGER,
    chapters_json TEXT NOT NULL DEFAULT '[]',
    file_size INTEGER,
    file_mtime INTEGER,
    probed_at TEXT NOT NULL,
    probe_error TEXT
);
```

- `book_audio_metadata` is keyed by path and re-probed when `file_size` or `file_mtime` changes (or on explicit refresh). Chapter JSON: `[{"title": "...", "start_ms": 0, "end_ms": 12345}]`.
- No new index needed; progress lookups use the primary key.
- `merge_media_item_conn` in `src-tauri/src/db/media.rs` must also move `book_audio_progress` rows to the survivor (same pattern as `reading_progress`, using `INSERT OR REPLACE` on PK collision, preferring survivor). Extend the existing dedupe merge test to cover audio progress.

### 3.2 Rust commands (new module `src-tauri/src/commands/book_audio.rs`)

Register in `src-tauri/src/lib.rs`. Thin commands over DB helpers in `db/books.rs` (or a new `db/book_audio.rs` if `books.rs` gets too large; follow existing module split style).

| Command | Input | Output | Notes |
| --- | --- | --- | --- |
| ~~`list_book_audio_files`~~ | - | - | **Not added**: the reader reuses the existing `getMediaDetail(media_id)` (`media_files` rows) and splits them client-side with the pure `splitBookFiles` helper (`src/lib/reader/audio/sources.ts`), which natural-sorts audio parts and lists readable documents (pdf/epub/txt). |
| `prepare_book_audio_file` | `media_id`, `file_path` | `()` | **Security gate** (implemented): validates non-empty path, attachment row in `media_files` for this `media_id` (`book_file_is_attached`), audiobook extension, file exists on disk, then `app.asset_protocol_scope().allow_file(&path)`. The frontend calls `assetUrl(filePath)` (wraps `convertFileSrc`) after it succeeds. |
| `probe_book_audio_file` | `file_path` | `BookAudioMetadata` | Returns cached metadata if size/mtime match; otherwise runs bundled ffmpeg, parses duration + chapters, stores row and returns. On failure stores `probe_error`, returns metadata with empty chapters and error message (frontend falls back to part-only chapters using `<audio>` duration). |
| `get_book_audio_progress` | `media_id`, `file_path` | `BookAudioProgress \| null` | |
| `get_book_audio_resume_position` | `media_id`, `file_path` | `f64` | Authoritative resume position: 0 if finished, position < 3 s, or inside the end tail (`min(10% of duration, 30 s)`); otherwise the saved position. The frontend does not mirror this policy. |
| `list_book_audio_progress` | `media_id` | `BookAudioProgress[]` | Used to choose last part (newest `updated_at` row among the book's parts) and the saved playback rate. |
| `save_book_audio_progress` | input struct | `BookAudioProgress` | Clamp rate to [0.5, 3.0], position >= 0, position <= duration if known; sets `finished` via the resume helper; writes `updated_at` (existing timestamp convention). |

ffmpeg probe details:

- Resolve bundled ffmpeg with `subtitle_sync::find_ffmpeg_bin()` (existing locator used by clip export and subtitle sync); reuse it, do not duplicate.
- Run `ffmpeg.exe -hide_banner -nostdin -i <file> -f ffmetadata -<nul>` capturing stdout; parse `[CHAPTER]` blocks (`TIMEBASE`, `START`, `END`, `title`) and global `duration` from stderr as fallback, or read duration from the ffmetadata output if present. A dedicated pure parser `parse_ffmetadata_chapters(text) -> Vec<AudioChapter>` lives in Rust with unit tests over sample m4b-style metadata, no chapters, multi-chapter, and unusual timestamps.
- Timeouts: kill ffmpeg after ~10 s; failure never blocks playback — the `<audio>` element still gives duration and parts still play.
- Paths with non-UTF-8 or special characters: pass as `OsStr` arg, not via shell.

### 3.3 Frontend module layout

```
src/lib/reader/audio/
  types.ts         // ReaderAudioSource, TimelineChapter, PlaylistPart, progress types
  playlist.ts      // pure: build global timeline from parts, offset chapters, map global<->part time
  chapters.ts      // pure: chapter lookup by time, next/prev chapter
  format.ts        // pure: mm:ss/h:mm:ss, rate labels, clamp
  sources.ts       // classify files (audio vs ebook), natural sort of parts, probe chapters
  (no resume.ts: the resume/finish policy is authoritative in Rust, see get_book_audio_resume_position)
src/components/reader/audio/
  ReaderAudioDock.tsx       // layout, rows, controls; source-agnostic props; chapter ticks; scoped keys
  AudioSourceSelect.tsx     // audiobook part + text document picker and "Listen (audio only)" action
  AudioChapterMenu.tsx      // chapter jump list (grouped by part for multipart books)
  AudioChaptersSidebar.tsx  // Listen-mode chapters sidebar grouped by part
  useAudioBookSource.ts     // HTMLAudioElement engine -> ReaderAudioSource
  useReaderMediaSession.ts  // best-effort MediaSession metadata + play/pause/seek actions
  useDismiss.ts             // outside-click + Escape dismiss for popovers
src/components/reader/AudioListenPane.tsx  // Listen-mode now-playing main pane
src/components/reader/AudioListenPane.tsx  // Listen-mode "now playing" main area
scripts/check-reader-audio.mjs             // pure-logic checks
```

Register new Rust commands and TS types in `src/lib/api.ts` and `src/types.ts` (or a dedicated `src/lib/reader/audio/types.ts` for frontend-only shapes). Keep `api.ts` wrappers flat like existing book wrappers.

### 3.4 Reader window state and source switching

`BookReaderView` currently receives `target.filePath`; the format and content loaders derive from it. Changes:

- Add internal `activeDocumentPath` state initialized from `target.filePath` when it is an ebook; `null` when the opened file is audio.
- Load the book's file list on mount (`api.getMediaDetail(mediaId)` → `splitBookFiles`; documents kept are readable formats pdf/epub/txt). Determine `hasTextSources`, `hasAudioSources`, and initial mode:
  - opened file is ebook -> Read mode, dock present (collapsed) if audio exists;
  - opened file is audio -> Listen mode with that file as active audio, no document until the user picks one.
- The document content components (`PdfReader`, `PdfReflowReader`, `EpubReader`, `TxtReader`) key off `activeDocumentPath`; switching document swaps the content without unmounting the dock or audio engine.
- The audio engine (`useAudioBookSource`) lives at the `BookReaderView` level, outside conditional text rendering, so Listen <-> Read transitions and part switches never lose the `<audio>` element.
- Header controls that only make sense with a document (view mode, font, search) are hidden or disabled in Listen mode; the existing `ReaderHeader` receives a `hasDocument` flag rather than a second header component.
- The URL `filePath` remains the entry point only; switching sources inside the window does not change the URL. `open_book_reader_window`'s existing reload-on-different-file behavior is unchanged.

### 3.5 Playback engine (`useAudioBookSource`)

- One `<audio>` element created imperatively (ref) with `preload="metadata"`; `src` set to `assetUrl(audioFilePath)` after `prepare_book_audio_file` resolves.
- Events: `loadedmetadata` -> duration; `timeupdate` -> position (UI + throttled save); `ended` -> next part or finished; `error` -> error state with Retry; `play`/`pause` -> state.
- Playlist: `playlist.ts` derives cumulative start times from per-part durations (from probe metadata; for the active part use `audio.duration` once loaded). Global seek = find part by global time, set `src` if part changes, seek local time after `loadedmetadata`; otherwise just set `currentTime`. Chapter boundaries across parts are offset by cumulative duration.
- Speed: `audio.playbackRate = rate` (pitch preserved by default in WebView2; do not change `preservesPitch`). Applied on every `loadedmetadata` too.
- Volume/mute stored in reader prefs (UI state, not DB).
- Position polling for the seek bar uses `requestAnimationFrame` only while playing, plus `timeupdate`; no interval leaking when paused. Save throttling in a small helper using a monotonic clock and a trailing save on pause/unmount.
- Window close: beforeunload/close handler triggers a final save; Tauri window close also handled on the Rust side? Keep it frontend-driven with `getCurrentWindow().onCloseRequested` (pattern used elsewhere) or a best-effort synchronous save call; document that a hard kill may lose up to 5 s.

### 3.6 Asset streaming risk and fallback

Before building UI, run a spike: allow one audio file via `asset_protocol_scope().allow_file` and confirm in WebView2 that `<audio>` plays, seeks (`currentTime` set to arbitrary positions), and reports duration for a large m4b/mp3. Tauri's asset protocol needs to support HTTP Range for seeking to work reliably.

- If Range works: use it as designed (Phase 1 plan A).
- If seeking fails or the file is fully buffered: implement a custom URI scheme handler in Rust (Tauri `register_uri_scheme_protocol` or `register_asynchronous_uri_scheme_protocol`) that serves the allow-listed file with `Accept-Ranges` / `206 Partial Content` support, and have `prepare_book_audio_file` return that URL. Frontend treats the URL as opaque, so the switch is contained in one command.
- Either way, the `prepare_book_audio_file` allow-list gate stays the only way to obtain a playable URL.

### 3.7 Validation and edge cases

- Path validation: exact match against `media_files.file_path` for the given `media_item_id` (use canonical/same-path comparison consistent with the rest of the app), extension in `AUDIOBOOK_EXTS`. Reject anything else with a clear error.
- Missing file on disk: dock shows "File not found" state with part disabled; other parts still playable.
- Duration unknown (corrupt metadata / probe failure): seek bar disabled until `<audio>` reports a finite duration; NaN/Infinity guarded everywhere.
- Part ordering: natural sort by `file_name` (existing `parser.rs` part extraction gives `part` at scan time; `media_files.episode` may carry it — check and use it when present, else natural sort). Pure function with tests covering "Part 2 vs Part 10", Arabic numerals in filenames, and single file.
- Multipart with a part missing: playlist uses available files; chapters offset by the parts actually present.
- Switching books/parts: ignore stale async callbacks (probe/prepare responses) using a request token.
- Theme: dock uses `hsl(var(--...))` tokens only; no hardcoded palette; test both themes, including the glowing focus rings used elsewhere.
- Window resize down to min width 640 px: dock row 2 wraps or condenses (times inline, speed/volume in compact form); no horizontal overflow.
- Audio continues when the text pane is scrolled/searched; no interaction between right search sidebar and audio.

### 3.8 Native menus and dialogs

Any confirmation (e.g., "Play from start?") is a themed in-window dialog consistent with existing reader dialogs, not a browser `confirm`.

---

## 4. Implementation order

Each step ends with its own checks; do not batch the whole phase before verifying.

1. **Spike: asset streaming/seek** - DONE (source inspection, Tauri 2.13.0): `tauri/src/protocol/asset.rs` handles `Range` headers with `Accept-Ranges: bytes`, `206 Partial Content`, `Content-Range`, and `416` for unsatisfiable ranges; MIME type is sniffed from magic bytes + path (`MimeType::parse`), so m4b/mp3/m4a/opus/flac get real audio content types. Plan A (allow-listed asset URL via `assetUrl`) stands; still confirm real seeking for a large m4b in the step 11 manual pass, and keep the custom-scheme handler as the documented fallback.
2. **DB + Rust progress commands** - DONE: migration adds `book_audio_progress` + `book_audio_metadata`; `db/book_audio.rs` progress helpers, resume/clamp policy, attachment gate, metadata cache, 9 tests; merge moves audio progress to the survivor; commands registered in `lib.rs`.
3. **ffmpeg probe + chapter parser** - DONE: `commands/book_audio.rs` async probe using bundled ffmpeg (`subtitle_sync::find_ffmpeg_bin()`, 10 s timeout, threads drain pipes), cache by size+mtime, failures cached as `probe_error`; pure `parse_ffmetadata_chapters` / `parse_ffmpeg_duration_ms` with parser tests; verified against bundled ffmpeg on a generated chaptered mp3.
4. **File list + prepare commands** - DONE: `list_book_audio_files` dropped in favor of `getMediaDetail` + pure `splitBookFiles`; `prepare_book_audio_file` allow-list gate implemented and registered; TS types and `api.ts` wrappers added.
5. **Pure frontend logic** - DONE: `playlist.ts`, `chapters.ts`, `format.ts`, `sources.ts` + `scripts/check-reader-audio.mjs` (93 checks). `resume.ts` was dropped: the Rust command is authoritative for resume/finish.
6. **Audio engine hook** - DONE: `useAudioBookSource` with lazy `new Audio()` (`preload="metadata"`, Tauri asset URL via `assetUrl`), background probe of all parts for durations/chapters, continuous timeline when complete (per-part local time space otherwise), auto-advance on part end, 5 s throttled save + forced save on pause/seek/part switch, resume on load, finished replay-from-start, error + retry.
7. **Dock UI (single source, single part)** - DONE: `ReaderAudioDock` (collapse, transport, seek, speed menu, volume/mute, error + Retry), `AudioListenPane`, `AudioChaptersSidebar`, `ReaderToolbar` Listen-mode variant, `BookReaderView` wiring for books opened on an audio file.
8. **Multipart + chapter jumps** - DONE: `AudioSourceSelect` part list, `AudioChapterMenu` jump list grouped by part, chapter tick marks on the seek bar, adaptive prev/next (chapter skip when >1 chapters, else ±15/30 s), Listen-mode sidebar grouped by part.
9. **Text + audio together** - DONE: `activeDocumentPath` state with a setter; source selector lists audio parts and readable text documents; picking a document loads it in the pane while audio keeps playing; "Listen (audio only)" drops the document without stopping audio; outgoing document reading progress is flushed before switching; header/footer/search/font controls gated in Listen mode.
10. **Keyboard, media session, persistence polish** - DONE: dock-scoped keys (Space, ArrowLeft/Right ±10 s, Shift+Arrow = chapter/±30 s, ArrowUp/Down volume; native controls and open listboxes keep their keys), `Ctrl+Alt+Space` global toggle, best-effort MediaSession metadata/actions/position, collapsed pref in reader prefs (no height pref; dock is content-sized), window-close flush via `onCloseRequested`, fullscreen bottom strip so the dock stays above the overlay footer.
11. **Verification pass** - IN PROGRESS: automated checks DONE (`npx tsc --noEmit`, `npx vite build`, `npm run check:reader-audio`, `cargo test --lib` 286 passed); `docs/OVERVIEW.md` feature list updated. PENDING: the manual acceptance script in §5 in a real Tauri window with audio files (Seek/Range behavior on a large m4b, m4b chapters, missing-file part, theme pass, resume across restart).

---

## 5. Checks and tests

Existing checks that must stay green: `cargo test --lib`, `npx tsc --noEmit`, `npx vite build`, `node --experimental-strip-types scripts/check-ocr-lang.mjs` (and any other check scripts touched by shared reader code).

New automated checks:

- **Rust unit tests** (`db::books::tests` or `db::book_audio::tests`, plus parser tests):
  - progress save clamps rate/position and computes `finished` via resume rule;
  - resume rule boundaries (0 s, < 3 s, mid-file, within 30 s of end, `finished = true`, duration unknown);
  - `get/list` round-trip and isolation between different files of the same book;
  - merge duplicate books moves audio progress to survivor and resolves PK collisions;
  - `parse_ffmetadata_chapters`: m4b-style with multiple chapters, none, missing titles, fractional timebase, end < start guard;
  - chapter fallback/offset helper if any lives in Rust (otherwise covered by JS checks);
  - prepare allow-list rejects unknown path, wrong media id, wrong extension (pure validation helper test).
- **`scripts/check-reader-audio.mjs`**:
  - playlist offsets and global<->part conversion for 1, 2, and 3 parts, including missing durations;
  - chapter lookup at exact boundaries and before first chapter;
  - part natural sort (Part 2 < Part 10, Arabic filenames, single file);
  - timeline chapter fallback per part and chapter navigation boundaries;
  - time formatting (under 1 h, over 1 h, zero, null).
  - (Resume policy is not mirrored in JS: it lives only in Rust, covered by `db::book_audio::tests`.)
- **Manual acceptance script** (documented here, run in a dev window):
  1. Open a multipart mp3/opus book -> Listen mode, parts ordered, auto-advance at part end with correct times.
  2. Seek inside part 1, across parts, and via chapter tick; verify the audio position matches the displayed time after seek.
  3. Open an epub with attached audio -> text visible, dock collapsed; pick audiobook -> plays while text remains; scroll text; switch back to Text source -> text stays, audio unaffected.
  4. Restart app, reopen book -> resumes last part at saved position; reading progress of the ebook unchanged.
  5. Speed 1.5x, close, reopen -> speed persists and position saved.
  6. Light/dark theme pass over dock, source select, chapter list, error state; check focus visibility and no native tooltips.
  7. Missing-file part shows error; other parts play.
  8. Play a file with embedded chapters (m4b) -> chapters listed and jumpable.

---

## 6. Risks and open technical questions

| Risk | Mitigation / decision point |
| --- | --- |
| WebView2 asset protocol Range seeking unreliable for large audio | Step 1 spike decides; fallback is a Rust URI scheme handler with 206 support behind the same command. |
| `ffmpeg -f ffmetadata` output differs across containers (m4b chapters vs mp3 ID3 chapters) | Parser is pure and tested; probe failure degrades to part-only chapters + `<audio>` duration, never blocks playback. |
| Multipart duration requires probing every part before a global seek bar works | Probe parts lazily: on first Listen of the book, probe all parts in the background (bounded), show per-part seek until all durations are known, then continuous timeline; cache makes later opens instant. |
| 5 s progress cadence loses position on hard kill | Accept; also save on pause/seek/part switch/close-request. |
| Existing reader shortcuts conflict with audio shortcuts | Scope new keys to dock focus plus one explicit `Ctrl+Alt+Space`; test existing shortcuts list in `BookReaderView`. |
| `BookReaderView` is large; adding audio state increases complexity | Keep engine in `useAudioBookSource`, pure logic in `src/lib/reader/audio/`, dock in its own component folder; do not move existing reader code in this phase. |
| Part ordering when `part` metadata is absent | Natural-sort fallback, pure tested function; the scanner already extracts part numbers into the parsed model, but check what actually lands in `media_files` before coding. |

---

## 7. File checklist (expected touch points)

New files (as implemented): `src-tauri/src/db/book_audio.rs`, `src-tauri/src/commands/book_audio.rs`, `src/lib/reader/audio/{types,format,sources,playlist,chapters}.ts`, `src/components/reader/audio/{useAudioBookSource,useReaderMediaSession,useDismiss}.ts`, `src/components/reader/audio/{ReaderAudioDock,AudioSourceSelect,AudioChapterMenu,AudioChaptersSidebar}.tsx`, `src/components/reader/AudioListenPane.tsx`, `scripts/check-reader-audio.mjs`.

Modified: `src-tauri/src/lib.rs`, `src-tauri/src/db/migrations.rs`, `src-tauri/src/db/books.rs` (merge move + test), `src/components/reader/BookReaderView.tsx`, `src/components/reader/ReaderToolbar.tsx` (format widened with `"AUDIO"`, `listenMode` gating), `src/lib/api.ts` (`assetUrl` + book audio wrappers), `src/types.ts`, `docs/OVERVIEW.md`, this plan and the roadmap.

Do not touch: `src/components/ListDetailView.tsx` (pre-existing unrelated modification), existing book dedupe behavior beyond the merge move, video player window/mini-player.
