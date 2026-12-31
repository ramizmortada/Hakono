# Reader Audio Roadmap - Books, TTS, and Audiobooks

Status: **Phase 1 (audiobook dock + Listen mode) and Phase 2 (local Piper TTS read-aloud, shared dock, highlight, resume anchor, voice dialog) implemented, including the Phase 2.1 UX polish (click-to-read a sentence, follow pauses on manual scrolling with a "Follow reading" button, identical collapsed/expanded dock header, passive chapter label, quiet runtime status in Manage voices); manual acceptance pending**; Phase 3 not started. Phase 1 is specified in [reader-audio-phase-1-plan.md](./reader-audio-phase-1-plan.md); Phase 2 in [reader-audio-phase-2-plan.md](./reader-audio-phase-2-plan.md). The plan's status section is the source of truth for what shipped.

Out of scope for the whole roadmap: DRM-protected audiobooks, cloud accounts/sync, commercial audiobook stores, transcoding.

---

## 1. Direction

The **reader window is the single surface for a book**. Inside it, a book can be consumed as:

- **Read** - the ebook/PDF/TXT document only (today's reader).
- **Listen** - an attached audiobook file (m4b/mp3/m4a/opus/flac, single file or scanned multipart folder).
- **Read aloud** - TTS over the ebook text, OCR text, or PDF reflow text, with sentence and word highlighting.

Read and Listen are not exclusive: the text pane can stay visible while an audiobook plays ("eye and ear at once"). Audio lives in a **collapsible bottom dock** that owns one shared transport (play/pause, seek, speed, skip, chapter jump) and a **source selector** (text TTS vs. audiobook file). The same dock is reused for TTS and external audio so the player controls only exist once.

TTS is **local-first** (runs offline, cached per sentence, never regenerated for a speed change) with **optional online Microsoft voices**. Modularity is built as **official feature packs + on-demand component downloads**, not a third-party plugin system (yet).

---

## 2. Settled product decisions

| Area | Decision |
| --- | --- |
| Window model | One window per book (`book-reader-{media_id}`), reused for text, audio, or both. No separate audiobook player app. Audio-only books open the same window in Listen mode with the text pane hidden. |
| Dock | One collapsible bottom dock. Shared transport component for TTS and external audio. Source selector shown when the book has both text and audio. |
| "Both at once" | Text visible + audiobook playing. Chapter/time from the audio, current chapter highlighted. **No word-by-word sync with human narration in v1** - that is the Phase 5 forced-alignment experiment. |
| TTS highlight | Sentence + word highlight in EPUB, TXT, PDF reflow, and OCR-cached scanned PDFs. PDF canvas page view: page-follow only (turn to page N), no word highlight. |
| Progress | Separate per mode. Reading: existing `reading_progress` (per file). Audiobooks: new `book_audio_progress` (Phase 1). TTS: resume anchor (sentence index + offset + page, Phase 2). Modes never overwrite each other. |
| Multi-file audiobooks | The scanner already groups multipart folders into one book. Phase 1 lists every audio file as parts of one playlist with a continuous seek bar (part boundaries offset into a global timeline). |
| Audio engine | In-window HTML5 `<audio>` element first (WebView2, playbackRate, simple dock integration). mpv only if a later system-level mini-player is wanted. |
| Chapters | Embedded chapters (m4b etc.) read with the bundled `ffmpeg -f ffmetadata`; cached. Fallback: one entry per part. |
| TTS engine (local) | Piper (multi-language ONNX, per-voice on-demand download). Kokoro 82M as an optional English quality pack. |
| TTS engine (online) | Microsoft neural voices (Edge TTS endpoint as best-effort, Azure Speech if a supported contract is wanted). Optional, user-enabled. |
| TTS fallback | WebView2 `speechSynthesis` for zero-download instant playback; no caching, no sentence/word timeline. |
| Language policy | **English first.** Any other language ships only if a voice preview sounds acceptable. If local quality is poor, the language is Microsoft-online-only or not offered - English-only is an acceptable outcome. Arabic: Microsoft online first; Piper `ar_JO` offline only if its preview passes. |
| Mixed-language books | Language detected per sentence/paragraph (reader already has OCR language classification); each language maps to its chosen voice; language is part of the cache key. |
| TTS caching | Synthesize per sentence. Cache key = hash(normalized text + language + voice id + engine version). Speed/pitch are playback-only. Voice change = new key; old entries age out via LRU. |
| Modularity | Official feature packs + on-demand component downloads reusing the `fetch-mpv.mjs` / `fetch-ffmpeg.mjs` pattern (pinned URL + SHA-256 + local cache). No third-party plugin system until core feature boundaries are stable. |

Reader UI rules that still apply to all audio work: left chapters sidebar independent from right search sidebar; light/dark theme tokens only; `theme-switching` guard; no tooltips/`title` attributes; low-contrast typography; themed dialogs; no new browser `localStorage` for durable state that belongs in SQLite.

---

## 3. Engine and cache choices

| Engine | Role | Offline | Audio cache | Timing for highlight | Phase |
| --- | --- | --- | --- | --- | --- |
| Browser / WebView2 `speechSynthesis` | Zero-download fallback | Yes | No | Word events only, imprecise | 2 (fallback) |
| Piper (ONNX) | Default local engine, multi-language | Yes | Yes (WAV/Opus we write) | Estimated per word from duration | 2 |
| Kokoro 82M (ONNX) | Optional English quality pack | Yes | Yes | Estimated | 3 |
| Edge TTS (Microsoft neural, unofficial endpoint) | Online option, best-effort | No | Yes (MP3 bytes + word boundaries) | Exact word boundaries | 3 |
| Azure Speech (official) | Online option if a supported contract is wanted | No | Yes | Exact word boundaries | 3 (optional) |

Cache layout (Phase 2):

- Files under the app data dir, e.g. `tts-cache/<voice-id>/<key>.wav|mp3`, keyed by the sentence hash.
- SQLite `tts_cache`: `key` PK, `text_hash`, `lang`, `voice_id`, `engine`, `engine_version`, `file_path`, `duration_ms`, `word_timings_json`, `size_bytes`, `last_used_at`, `pinned` (keep book offline).
- LRU eviction by `last_used_at` with a configurable size cap; pinned entries are kept.
- Streaming: synthesize current + next 2 sentences in a small worker pool; play the first as soon as it is ready.
- Per-voice model downloads live under a separate `tts-voices/` directory managed by the component download manager.

Sentence/word model:

- Segment with `Intl.Segmenter` (RTL- and CJK-safe) instead of punctuation regexes.
- One stable sentence model shared by TTS, highlight, resume anchor, and progress.
- EPUB: post-process injected chapter DOM into sentence/word ranges or use CSS Custom Highlight API; PDF reflow already exposes sentence spans; TXT is split per paragraph/sentence.

---

## 4. Architecture map

| Area | Where |
| --- | --- |
| Reader window shell, document load, prefs | `src/components/reader/BookReaderView.tsx` |
| Reflow sentence spans | `src/components/reader/PdfReflowReader.tsx` |
| EPUB injected HTML, TXT reader, PDF canvas | `src/components/reader/EpubReader.tsx`, `TxtReader.tsx`, `PdfReader.tsx` |
| Chapters/bookmarks sidebar, outline helpers | `src/components/reader/ReaderChaptersSidebar.tsx`, `src/lib/reader/bookChapters.ts` |
| OCR text and language detection | `src/lib/reader/ocrEngine.ts`, `src-tauri/src/db/books.rs` (`page_ocr_cache`) |
| Audio dock UI (new) | `src/components/reader/audio/` |
| Pure audio/speech logic and checks (new) | `src/lib/reader/audio/`, `scripts/check-reader-audio.mjs` |
| Book commands | `src-tauri/src/commands/books.rs`; new modules `commands/book_audio.rs` (P1), `commands/books_tts.rs` (P2) |
| Reader window creation | `open_book_reader_window` in `commands/books.rs`; routing in `src/main.tsx` |
| DB migrations | `src-tauri/src/db/migrations.rs` (`open_and_migrate`, idempotent `CREATE TABLE IF NOT EXISTS` blocks) |
| Book DB helpers and merge | `src-tauri/src/db/books.rs`, `db/media.rs` (`merge_media_item_conn` must move new book tables) |
| Audiobook scan/grouping | `src-tauri/src/parser.rs` (`EBOOK_EXTS`, `AUDIOBOOK_EXTS`, multipart grouping, `part`) |
| Bundled binaries and downloads | `src-tauri/tauri.conf.json` externalBin; `scripts/fetch-mpv.mjs`, `fetch-ffmpeg.mjs` pattern |
| Settings UI | `src/components/SettingsDataTab.tsx` and settings tabs; new audio/voice settings tab (P2/P3) |
| Frontend API wrappers and types | `src/lib/api.ts`, `src/types.ts` |

Bundling baseline today: `mpv` + `ffmpeg` external sidecars (fetched at build), `pdfium`/`tesseract`/`pdfium.wasm` in the frontend bundle, NSIS installer, updater. TTS models/voices are **not** bundled; they download on demand.

---

## 5. Phase map

| Phase | Goal | Ships | Exit criteria |
| --- | --- | --- | --- |
| **1. Reader audio dock + Listen mode** | One window can play book text, audiobook, or both | Audio dock in reader window; audiobook parts playlist; embedded chapters via ffmpeg; per-file audio progress/resume; text stays visible while audio plays; source switching within the window | Listen-mode acceptance script passes in a running app; seeking works over the asset protocol; progress survives restart; existing reader checks stay green |
| **2. Local TTS + Read-aloud mode** | Offline read-aloud with caching and highlight | Piper runtime + voice download manager (component download foundation), sentence cache + DB table, Read-aloud mode in the shared dock, sentence/word highlight in EPUB/TXT/PDF reflow/OCR text, PDF page-follow in canvas view, resume anchor, speed/voice controls | Same sentence never synthesizes twice; speed change does not re-synthesize; highlight tracks playback in all supported formats; works with network off after voice download |
| **3. Online voices + language gating** | Microsoft neural voices as an option; safe language rollout | Edge/Azure online engine using the same cache and dock, exact word boundaries, per-voice preview/sample screen, supported-language table with enablement only after preview approval, mixed-language voice mapping, Kokoro English pack | User can preview voices before choosing; online voices cache to the same store; disabled languages never appear in pickers |
| **4. Feature packs + installer slimming** | Video-only users do not carry book features | Capability flags (`books`, `audiobooks`, `tts`) gating book UI chunks and commands; settings toggles; on-demand downloads for PDFium/tesseract/OCR data; lazy-loaded reader; optional "Books" pack in the installer/updater | Disabling Books hides book entry points and skips loading reader chunks; a clean install without the pack has a smaller footprint; enabling installs components into a managed cache |
| **5. Later experiments** | Deferred nice-to-haves | Forced alignment for audiobook-to-text follow (on-device Whisper transcript + fuzzy match, best-effort, EPUB first); mpv-based background mini-player; public extension API | Each is a separate spike approved on its own; none blocks Phases 1-4 |

Phase ordering rationale: Phase 1 establishes the shared transport, source switcher, and per-mode progress that TTS will reuse, and it ships user-visible value without needing a model runtime or downloads. Phase 2 needs the download manager for voices, so that foundation lands there; Phase 4 generalises it to all heavy components.

---

## 6. Data model across phases

| Table | Phase | Purpose |
| --- | --- | --- |
| `reading_progress` (existing) | - | Per-file text position (page, scroll, sentence index) |
| `book_audio_progress` | 1 | Per-file audio position (seconds), duration, rate, updated_at; PK (media_item_id, file_path) |
| `book_audio_metadata` | 1 | Cached ffmpeg probe per audio file: duration_ms, chapters_json, size, mtime, probed_at |
| `tts_cache` | 2 | Sentence audio cache index (see §3) |
| `book_tts_progress` | 2 | Per-media TTS resume anchor (file_path, sentence index/text hash, page, voice, updated_at) |
| `audio_alignments` | 5 | Optional timestamp map per (audio file, text file) |

Migration rules: append tables to the idempotent block in `open_and_migrate`; every new book-owned table with a `media_item_id` must be moved by `merge_media_item_conn` and covered by a dedupe merge test.

Cache directories: `<cache_dir>/tts-cache/`, `<app_data_dir>/tts-voices/`, `<app_data_dir>/components/` (Phase 4 download manager).

---

## 7. Open questions and deferred decisions

- **Forced alignment (Phase 5):** need to compare on-device Whisper model sizes and per-hour processing time before committing. Only EPUB/TXT with an unabridged same-language recording is a candidate; PDF/OCR and translated editions are out of scope.
- **Arabic offline:** decided only after listening to Piper `ar_JO` previews; until then Arabic runs through Microsoft online.
- **Azure contract:** only if Edge TTS proves unreliable enough to need a paid, supported API.
- **Third-party extension API:** revisit after Phase 4, when capability flags, component manifests, and download management are stable.
- **mpv mini-player:** revisit after Phase 1 if users want audiobook playback while the main library window is active (the reader window can simply stay open until then).
- **Scanned PDF word highlight:** relies on OCR text; coordinate overlay on PDF canvas is not planned.

---

## 8. Defaults assumed for planning

1. Arabic is Microsoft-online-first; no offline Arabic commitment in Phases 1-3.
2. Phase 1 is the audiobook dock/Listen mode, not the capability/download foundation. The download manager lands with Phase 2 voices; capability gating lands in Phase 4.
3. The dock's transport API is designed source-agnostic from Phase 1 so TTS plugs in without restructuring the dock.
