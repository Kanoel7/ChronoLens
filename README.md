# ChronoLens

**A modern, open-source Windows desktop time tracker & ManicTime alternative** — with a dark glassmorphic UI, AI semantic auto-tagging via your ChatGPT subscription, smart hourly rhythm insights, and rock-solid local SQLite storage.

[![License: MIT](https://img.shields.io/badge/License-MIT-818cf8.svg)](LICENSE)
![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-38bdf8.svg)
[![Latest Release](https://img.shields.io/github/v/release/Kanoel7/ChronoLens?color=34d399&label=Download)](https://github.com/Kanoel7/ChronoLens/releases/latest)

---

## Installation (Windows 10 / 11)

1. Go to [**Releases**](https://github.com/Kanoel7/ChronoLens/releases/latest) and download **`ChronoLens-Setup-x.x.x.exe`**.
2. Run the installer — no Node.js or .NET required (everything is bundled).
3. **ChronoLens** automatically appears in **Windows Start Menu / Search**, creates a Desktop shortcut, runs quietly in the System Tray, and checks GitHub Releases for future updates.

> **Upgrading?** ChronoLens automatically creates a verified SQLite backup before updating and never touches your database.

---

## Screenshots

### 24-Hour Interactive Timeline & AI Auto-Tagging
![ChronoLens Timeline](docs/screenshots/timeline.png)

### Multi-Tag & Application Statistics
![ChronoLens Statistics](docs/screenshots/statistics.png)

### Smart Insights & Average Day Profile by Hour
![ChronoLens Insights](docs/screenshots/insights.png)

---

## Highlights

- **Native Windows Background Tracker** (`C# / .NET 9`): tracks active apps, window titles, browser tab URLs (via Windows UI Automation — no browser extensions needed), Active/Away idle states, Away return dialog, and optional screenshots (off by default).
- **24-Hour Zoomable Timeline**: smooth mouse-wheel zoom (`1x–24x`) anchored to cursor, drag-to-tag, inline editing, and global Quick-Tag hotkey (`Ctrl+Alt+T`).
- **AI Auto-Tagger (Single Day & Multi-Day Batch)**: 1-click **Connect ChatGPT Account** (browser OAuth) or OpenAI API key, live model & reasoning effort picker, non-overlapping semantic block grouping using your historical tags, plus 1-click **Confirm / Discard**.
- **Statistics & Smart Insights**:
  - Multi-series **Line Chart** (`By Day / Week / Month`) with **Tags / Applications** toggle and custom date windows.
  - **Average Day Profile by Hour** — stacked proportional bars showing your typical hourly rhythm with the dominant activity on top.
  - **AI Period Recap** — token-efficient chronological narrative of any week, month, or year in your chosen language.
- **Read-Only ManicTime Importer**: safely migrates existing `ManicTimeReports.db` history incrementally without modifying it.
- **Light in the Background**: the window is unloaded while ChronoLens sits in the tray, so only the tracker and a small host process keep running.
- **Local-First & Resilient**: SQLite (WAL + versioned migrations), custom database drive/folder migration, automated weekly hot backups (`VACUUM INTO` + `PRAGMA integrity_check`), and built-in GitHub Releases auto-updater.

---

## Build from Source

### Prerequisites
- [Node.js 22+](https://nodejs.org/)
- [.NET 9 SDK](https://dotnet.microsoft.com/download/dotnet/9.0)

```bash
git clone https://github.com/Kanoel7/ChronoLens.git
cd ChronoLens
npm install
npm run build
npm start
```

To build the standalone Windows `.exe` installer locally:
```bash
npm run dist
```

---

## Privacy & Data

- **100% Local-First**: all tracking data lives in a single SQLite file on your machine (default `%LOCALAPPDATA%\ChronoLens\chronolens.db`, movable to any drive in **Settings**).
- **Encrypted Credentials**: ChatGPT tokens and API keys are stored encrypted with Windows DPAPI.
- **AI is Opt-In**: nothing leaves your PC unless you connect an AI account and trigger Auto-Tag or Period Recap (which only sends compressed activity summaries).

---

## License

MIT — see [LICENSE](LICENSE).
