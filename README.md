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
   - Once it gets a **statistically verified** lock (typically **~25–60 s** of dialogue—both halves of the clip must agree, with peak `z ≥ 4.0`), it applies the exact offset, shows a toast right over fullscreen video, **stops capturing audio**, and returns CPU usage to 0%. It will **not** auto-apply unverified guesses.
3. If you want to search farther than ±30 s, switch the dropdown (`±15 s`, `±30 s`, `±60 s`).

## Manual Hotkeys (still available anytime)
- `[` / `]` — Shift subtitles **-0.2 s** (earlier) / **+0.2 s** (later)
- `Shift` + `[` / `]` — Shift **-1.0 s** / **+1.0 s**
- `Alt` + `[` / `]` — Shift **-0.05 s** / **+0.05 s**
- `\` — Reset offset to `0.00 s`

*(Using a manual hotkey or button stops an active Auto-Sync run.)*

## Limitations
- Works on HTML5 `<track>` subtitles and players backed by `video.textTracks` (including `hidden` tracks used by Video.js, Plyr, HLS.js, Shaka, and most embedded iframe players). Newly buffered HLS/DASH subtitle cues stay shifted automatically.
- Cannot shift **burned-in** subtitles or players that parse `.vtt`/`.srt` purely in JS without exposing `video.textTracks` (the popup will tell you when it sees `0 native HTML5 caption tracks`).
- DRM-protected players (e.g., Netflix/Disney+) may block tab audio capture; Auto-Sync needs non-DRM audio and clear dialogue + pauses.
- If a video has **frame-rate drift** (e.g., 23.976 vs 25 fps) over a long movie, press `Alt + Shift + S` again later in the movie to re-lock.
