<div align="center">
  <img src="public/icon.svg" alt="Watchflow logo" width="84" />
  <h1>Watchflow</h1>
  <p>A local-first Windows app to organize your movies and shows, track what you watch, and download or stream torrents in one place. Built with <strong>Tauri v2</strong>, <strong>React</strong>, <strong>TypeScript</strong>, <strong>Rust</strong>, and <strong>SQLite</strong>.</p>

  <p>
    <a href="https://github.com/ramizmortada/watchflow/releases"><img src="https://img.shields.io/github/v/release/ramizmortada/watchflow?label=release&color=06c86f" alt="Latest release" /></a>
    <a href="https://github.com/ramizmortada/watchflow/releases"><img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2Framizmortada%2Fwatchflow%2Fmain%2F.github%2Fbadges%2Finstaller-downloads.json" alt="Downloads" /></a>
    <img src="https://img.shields.io/badge/platform-Windows-0078D6?logo=windows&logoColor=white" alt="Platform: Windows" />
    <img src="https://img.shields.io/badge/built%20with-Tauri%20v2-24C8DB?logo=tauri&logoColor=white" alt="Built with Tauri v2" />
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" /></a>
  </p>
</div>

Watchflow indexes your local movie and TV show folders, fetches posters and metadata from TMDB, tracks what you watch with statuses, tiers, episode progress, a dated diary, and reviews, downloads and streams torrents natively with a built-in engine, and includes an optional Gemini-powered **AI Companion** sidebar for mood-based recommendations.

![Watchflow](public/screenshot.webp)

## Features

### Browsing & Discovery
- **Local Library Indexing**: Recursively scans Movie and TV Show folders, parses titles, years, seasons, episodes, and resolutions, skips incomplete transfers, and watches folders for completed files.
- **TMDB Metadata & Custom Titles**: Fetches posters, backdrops, cast, directors, genres, runtimes, and ratings out of the box via Watchflow's TMDB proxy (with optional personal BYOK TMDB key override and Cinemeta/IMDb backup metadata), plus **Fix Match**, **Change Poster**, and **Custom Titles** for adding and editing local or manual entries without a TMDB ID.
- **Discover, Directors & Unified Title Pages**: Browse TMDB movies and TV shows with **Storage** filters (*On Disk*, *Not on Disk*, *In Downloads*, *Notifying*, *Custom Movies*) and tracking-status filters, explore the **Directors** directory with cached profile avatars, open actor/director filmographies, and view full season episode lists, trailers, recommendations, and a **Screenshots** gallery (with lightbox and timestamp playback) alongside **Play** for local files and **Download / Stream** for missing episodes.
- **Command Search (`Ctrl+K`)**: Instant global search across your library, Movies, Shows, and People with typo-tolerant fuzzy matching, TMDB typo recovery, recent searches, and one-click playback.
- **AI Companion Sidebar**: Optional Gemini-powered assistant that recommends what to watch from your local library based on your mood, with one-click *Copy Prompt* for external AI tools.
- **Windows Folder Icons**: Optionally saves `poster.jpg` and renders HD folder thumbnails (`poster.ico` + `desktop.ini`) in Windows Explorer.

### Tracking & Lists
- **Watch Tracking & Tiers**: Organizes every title by status (*Planned*, *Watching*, *Completed*, *On Hold*, *Dropped*, *Untracked*), planned priority (*Up Next*, *Soon*, *Someday*), and tier rating (*Favorite*, *Loved*, *Liked*, *Mixed*, *Disliked*, *Unrated*), plus favorites, optional mood categories, and bulk multi-select actions. Tracks TV progress episode by episode (mark an episode or a whole season watched, jump to the next episode) with faceted sidebar counts.
- **Diary, Entries & Share Cards**: **Log or Review** any movie or show with a date (day, month, or year precision), rewatch flag, status, tier, and optional review text with spoiler handling. The **Diary** view shows your viewing timeline with month, type, tier, rewatch, and search filters; the **Entries** view lists every log, note, and review; each title page includes its own **Logs & Reviews** section; and **Share Image** exports or copies styled entry cards as PNGs.
- **Home Activity, Custom Lists & Stats**: Home highlights **Next Episode**, **Continue Rewatching**, **Up Next**, **Recently Completed**, **Recent Lists**, and **Recent Reviews**. Create ranked or unranked **Titles Lists** and **Artists Lists** with Grid, Notes, and Tier drag-and-drop views, plus a **Stats** dashboard with watch time, status, tier, decade, and genre breakdowns.
- **Multi-User Profiles & Setup Guide**: Isolated per-profile SQLite databases (libraries, tracking, diary, notifying lists, folders) with shared API keys and a 4-step **Setup Guide** for fresh installs and new empty profiles.
- **Import & Export**: Import your history from **Musubi** (JSON/CSV), **Letterboxd** (CSV), or **Trakt.tv** (JSON/CSV) exports, including watched episodes, as either *Completed* or *Notifying*. Export your tracked Movies & Shows as Musubi-compatible JSON or CSV.

### Downloading & Alerts
- **Built-in Torrent Engine, Direct Downloads & Streaming**: Downloads and streams torrents natively using an embedded `librqbit` engine with persistent resume state, pause/resume/delete, **Force Recheck**, **Set Location**, Low/Medium/High traffic speed presets, system tray background downloading, card and customizable table views, and direct HTTP/HLS range streaming and chunked downloads. Completed downloads are indexed into the library automatically.
- **External `.torrent` & `magnet:` Handling**: Registers Watchflow as a Windows handler for `.torrent` files and `magnet:` links, opening the two-column **Add Download** dialog with file selection, folder presets, **Add & Start Download**, **Add Paused**, and **Stream Now**.
- **Stremio Add-ons & Torznab Search**: Connects user-configured **Stremio add-ons** (one-URL manifest import) and optional **Prowlarr/Jackett Torznab** indexers to find non-CAM/TS streams and torrents for movies and TV episodes.
- **Notifying & Release Alerts**: Add unreleased movies or ongoing TV shows to your **Notifying** list to check availability across enabled **Stremio add-ons** and **Torznab** indexers (plus live per-card availability checks from the header), get header bell and Windows toast alerts, choose a notification quality threshold, and auto-download subtitles when releases arrive.

### Watching & Player
- **Built-in & External Playback**: Dedicated built-in `mpv` player window with bundled `ffmpeg`, resume bookmarks, mini-player PiP, fullscreen overlay chrome, and docked Subtitles, Playback, Playlist, Chapters, and Shortcuts panels, or launch VLC, PotPlayer, mpv, MPC-HC, MPC-BE, or your system default player.
- **Subtitles & Auto-Sync**: Search and cache SubDL subtitles per title, auto-download Primary/Secondary subtitles on download, stream, or open, customize global subtitle styling, and run language-agnostic **Auto-sync** (`alass`) against audio or embedded tracks with live progress and one-click revert.
- **Clip Export & Screenshots**: Set **Start** / **End** clip markers on the seek bar, preview with Play/Pause/Stop or A-B loop, export lossless stream copies or burned-in subtitle MP4s via `ffmpeg`, and capture compressed high-quality JPEG screenshots (`S`).
- **Keyboard & Mouse Controls**: Remappable shortcuts (`←`/`→` for 10 s, `J`/`L` for 1 s, `Shift+←`/`→` for 30 s, `Ctrl+←`/`→` for 1 min, `,`/`.` for frame step, `[`/`]` for clip markers, `S` for screenshot) and mouse/wheel gestures.
- **In-App Updates & Settings**: Auto-saves settings, organizes preferences in a dedicated sidebar layout, supports launching at Windows startup, and checks GitHub Releases via Tauri's updater plugin.

## Installation

1. Download the latest Windows setup installer (`Watchflow_*_x64-setup.exe`) from [GitHub Releases](https://github.com/ramizmortada/watchflow/releases/latest).
2. Run the installer on Windows 10 or Windows 11 (64-bit). `mpv` and `ffmpeg` are bundled, so playback, thumbnails, subtitle sync, and clip export work out of the box.
3. Future releases can be installed directly from **Settings → Updates** inside the app.

## Setup

1. **Follow the Setup Guide**: On first launch (or when adding a fresh profile), pick a profile name and add your Movie and/or TV Show folders.
2. **TMDB API Key** *(optional override)*: Watchflow fetches TMDB posters and metadata out of the box through its rate-limited proxy. You can also paste your own free [TMDB v3 API key](https://www.themoviedb.org/settings/api) in the Setup Guide or Settings for dedicated quota.
3. **Add-ons & Indexers** *(optional)*: Paste a **Stremio add-on** manifest URL in the Setup Guide or **Settings → Indexers & Add-ons**, or connect a **Torznab** indexer (Prowlarr/Jackett) for online streams and torrent downloads.
4. **Video Player**: Use the built-in `mpv` player or pick any detected external player in Settings.
5. **Import Your History** *(optional)*: In **Settings → Import & Export**, bring in your Musubi, Letterboxd, or Trakt.tv data, or back up your Watchflow library as JSON/CSV.
6. **Subtitles & AI Companion** *(optional)*: Add a [SubDL API key](https://subdl.com/panel/api) for subtitle search/auto-download, and a Gemini API key for in-app AI recommendations.
7. **Video Thumbnails, Subtitle Sync & Clip Export**: `ffmpeg` is bundled with Watchflow, so frame thumbnails, automatic subtitle synchronization, clip trimming/export, and HLS-to-MP4 remuxing work out of the box.

## Development

```bash
npm install
npm run tauri dev
```

## Building & Releases

Push a `v*` tag (e.g. `v1.0.0`) to trigger the GitHub Actions release workflow in `.github/workflows/release.yml` (requires `TAURI_SIGNING_PRIVATE_KEY` configured in repository secrets).

## License

MIT. See [LICENSE](./LICENSE).

This product uses the TMDB API but is not endorsed or certified by TMDB.
