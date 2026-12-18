# ChronoLens — Agent Instructions

This repository contains **ChronoLens**, a public MIT-licensed Windows desktop time tracker built with Electron, React, TypeScript, Tailwind CSS v4, built-in `node:sqlite`, and a native C#/.NET 9 Windows background tracker (`tracker-win/`).

## Architecture Map
- `electron/main.ts` — Electron main process, frameless Mica window, System Tray, global hotkey, IPC handlers, Windows autostart.
- `electron/preload.ts` — Typed `window.chronolens` IPC bridge.
- `electron/db/bootstrap.ts` & `electron/db/database.ts` — Versioned SQLite migrations (`node:sqlite`), timeline/insights/statistics queries, period digest builder.
- `electron/services/trackerManager.ts` + `tracker-win/Program.cs` — Native Windows foreground window, idle/away, browser tab URL (UI Automation), and optional screenshot tracker.
- `electron/services/openaiAuth.ts` & `electron/services/aiTagger.ts` — ChatGPT OAuth PKCE (`chatgpt.com/backend-api/codex/models?client_version=1.0.0` & `/codex/responses`), non-overlapping AI auto-tagger (single-day & batch), and token-efficient AI Period Recap.
- `electron/services/backupService.ts` + `backupWorker.ts` — Atomic hot SQLite backups (`VACUUM INTO` + `PRAGMA integrity_check`, in a worker thread) and rotation.
- `electron/services/secretCodec.ts` — Encrypts OAuth tokens / API keys at rest (DPAPI). Read and write them only through `chronoDb.getSecret` / `setSecret`.
- `electron/services/updateService.ts` — GitHub Releases update checker and 1-click updater.
- `src/` — React UI (`TimelineView`, `StatisticsView`, `InsightsView`, `PeriodRecapCard`, `SearchView`, `TagsView`, `SettingsView`, modals).

## Memory & Performance Invariants
- The window is **destroyed** after 60s in the tray and is not created at all with `--minimized`. Never assume `mainWindow` exists: push events with `sendToWindow`, queue one-shot events (see `deliverPendingEvents`), and use `useKeepAlive` for UI state that must survive hiding.
- Register IPC with `handle(...)` in `main.ts` (sender check + in-flight tracking), not `ipcMain.handle`.
- Query time ranges through `ChronoDatabase.overlapping()`; do not load multi-year ranges with one `.all()`.
- Open tracker intervals live in memory and are flushed every 10s: call `flushOpenIntervals()` before reading `activities` in new queries.

## Critical Privacy Rule (Public Repo)
- **NEVER** commit personal data, usernames, local drive paths, `.db` files, OAuth tokens, API keys, or screenshots taken from real user data.
- For documentation screenshots, always use the built-in synthetic demo mock (`src/lib/demoMock.ts`) with no preload script.

## Build, Release & Local Upgrade Workflow (Windows)
When the user asks to ship an update or fix to ChronoLens:

1. **Typecheck & Verify**
   - On Windows PowerShell, use `npm.cmd` if PowerShell execution policy blocks `npm.ps1`.
   - Run `npm.cmd run typecheck` and `npm.cmd test` (database, export, and backup tests on synthetic data).

2. **Bump Version**
   - Increment `"version"` in `package.json` (e.g., `1.0.1` -> `1.0.2`). The version badge in the UI follows it automatically.

3. **Build Standalone Windows NSIS Installer**
   - Run `npm.cmd run dist` (builds Vite renderer, Electron TypeScript, isolated self-contained tracker in `dist-tracker-standalone/`, and `release/ChronoLens-Setup-<version>.exe`).
   - Note: `dist-tracker-standalone/` is intentionally separate from `dist-tracker/` so builds never fail with file-lock errors if the tracker is running.

4. **Publish GitHub Release**
   - Commit and push to `origin main`.
   - Publish the release with the `.exe` attached:
     ```powershell
     gh release create v<version> "release\ChronoLens-Setup-<version>.exe" --title "ChronoLens v<version>" --notes "..."
     ```
   - Note: Do not push changes under `.github/workflows/` unless the `gh` token has `workflow` scope.

5. **Upgrade Installed App on This PC (if installed)**
   - The user runs the installed NSIS version at `%LOCALAPPDATA%\Programs\ChronoLens\ChronoLens.exe` (which preserves their SQLite database automatically via `%APPDATA%\ChronoLens\bootstrap.json`).
   - To upgrade cleanly:
     ```powershell
     Stop-Process -Name "ChronoLens" -Force -ErrorAction SilentlyContinue
     Stop-Process -Name "ChronoLens.Tracker" -Force -ErrorAction SilentlyContinue
     Start-Sleep -Milliseconds 700
     Start-Process -FilePath "release\ChronoLens-Setup-<version>.exe" -ArgumentList "/S" -Wait
     Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
     Start-Process -FilePath "$env:LOCALAPPDATA\Programs\ChronoLens\ChronoLens.exe"
     ```
   - **Important**: Always clear `ELECTRON_RUN_AS_NODE` before launching `ChronoLens.exe` from an Electron-hosted agent shell (such as T3 Code), otherwise Electron starts in Node-only mode instead of opening the GUI window.
