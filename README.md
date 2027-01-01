# Subtitle Timing Shift (Auto-Sync Edition)

A 100% free, local, zero-dependency Manifest V3 Chrome/Edge/Brave extension that **automatically syncs** a site's **own** HTML5 subtitles against its live audio (like a lightweight in-browser `ffsubsync`)—no accounts, no paid APIs, no `.srt` files needed. Runs inside embedded `<iframe>` players too.

## Install / Update
1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select:
   `C:\Users\Kartik Gupta\.gemini\antigravity\scratch\subtitle-sync-extension`
   *(If you already loaded v1.0, click the circular Reload icon on the extension card.)*
4. Refresh any open video tab.

## How Auto-Sync & Custom Player Support Work
1. Play a video with captions turned **on** (refresh the tab once after installing/updating so the subtitle interceptor loads before the player fetches its captions).
2. Click the extension icon → **Auto-Sync** (or press **`Alt + Shift + S`**).
   - Works on **both** native HTML5 `<track>` / `video.textTracks` players **and** custom JS players that fetch `.vtt`/`.srt`/`.ass`/`.ttml`/JSON subtitle files and draw their own HTML overlay (like players where `video.textTracks` is empty).
   - On custom JS players, shifting or Auto-Sync displays a synced overlay from the site's own intercepted subtitle track and auto-hides the site's original duplicate caption text (toggleable in the popup). Returning offset to `0.00 s` (`\`) restores the site's original display untouched.
   - You can close the popup immediately—analysis continues in the background while you watch.
   - Once it gets a **statistically verified** lock (3-tier gate: **`~16 s`** clean dialogue, **`~22 s`** normal dialogue, **`~35 s`** noisy TV audio—both halves must agree, `z ≥ 4.2`), it applies the exact offset (and fixes `23.976 ↔ 25 fps` mismatches automatically), shows a toast right over fullscreen video, **stops capturing audio**, and returns CPU usage to 0%. Stops cleanly after `65 s` of audio without auto-applying unverified guesses.
3. If you want to search farther than ±30 s, switch the dropdown (`±15 s`, `±30 s`, `±60 s`).

## Manual Hotkeys & Drift Controls
- `[` / `]` (tap or hold continuously) — Shift subtitles **-0.2 s** (earlier) / **+0.2 s** (later)
- `Shift` + `[` / `]` — Shift **-1.0 s** / **+1.0 s**
- `Alt` + `[` / `]` — Shift **-0.05 s** / **+0.05 s**
- `\` — Reset offset & FPS rate to `0.00 s` / `1.000×`
- **FPS presets (`0.959×` / `1.000×` / `1.043×`) & `Mark A` → `Mark B`:** fix `23.976 ↔ 25 fps` or arbitrary linear speed drift.
- **Force overlay mode:** available in the popup if a site exposes `video.textTracks` but ignores in-place cue shifts.
- **If `Alt + Shift + S` doesn't fire:** check `chrome://extensions/shortcuts` (or `brave://extensions/shortcuts`) to bind it manually.

*(Using a manual hotkey or button stops an active Auto-Sync run.)*

## Limitations
- Works on HTML5 `<track>` / `video.textTracks` players (including `hidden` tracks) and custom JS players that fetch `.vtt`/`.srt`/`.ass`/`.ttml`/JSON subtitles. Newly buffered HLS/DASH subtitle cues stay shifted automatically.
- Cannot shift **burned-in** (hard-coded) subtitles or subtitle files embedded inside Web Workers/encrypted binary formats.
- DRM-protected players (e.g., Netflix/Disney+) may block tab audio capture; Auto-Sync needs non-DRM audio and clear dialogue + pauses.
- Videos with **commercial/act-break cuts** (sudden jumps at fade-to-blacks) need a subtitle file matched to the same rip, or a quick long-press `[`/`]` / `Alt+Shift+S` re-lock after the cut.
