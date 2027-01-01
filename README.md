# Subtitle Timing Shift

**Auto-sync or manually shift out-of-sync streaming subtitles in Chrome, Edge, and Brave—no `.srt` downloads, no accounts, no API keys, 100% local.**

[![Latest Release](https://img.shields.io/github/v/release/pokemonepisodes70-ops/subtitle-timing-shift?label=download&color=0284c7)](https://github.com/pokemonepisodes70-ops/subtitle-timing-shift/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-34d399)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-38bdf8)](manifest.json)

![Subtitle Timing Shift preview](store/screenshot-1280x800.png)

## Why Subtitle Timing Shift?

Most subtitle sync extensions either paywall search/sync, force you to hunt down your own `.srt` files, or break on embedded players. **Subtitle Timing Shift** works directly on the **site's own subtitles**—both native HTML5 `video.textTracks` and custom JS subtitle overlays—and includes a local Web Audio auto-sync engine inspired by `ffsubsync`.

## Features

- **Local Audio Auto-Sync (`Alt + Shift + S` or popup button):** listens to the tab's speech-band audio (`300–3400 Hz`) locally via `tabCapture` + offscreen Web Audio API while piping audio straight back to your speakers so nothing gets muted.
- **Fast, statistically verified locks:** 3-tier verification gate locks in **`~16 s`** (clean dialogue), **`~22 s`** (normal dialogue), or **`~35 s`** (noisy TV audio with `z ≥ 4.2`, split-half agreement across 10+ lines)—refuses to auto-apply random guesses and stops capturing automatically once locked.
- **Automatic FPS mismatch detection:** detects `23.976 ↔ 25 fps` mismatches (`1.043×` / `0.959×`) automatically once ≥ 30 s of dialogue is captured.
- **Manual drift calibration:** 1-click FPS presets (`0.959×`, `1.000×`, `1.043×`, pivoting around current playback time) plus 2-point **`Mark A` → `Mark B`** calibration to lock arbitrary speed drift across an entire episode.
- **Custom JS player support:** passively reads `.vtt`, `.srt`, `.ass`, `.ttml`, and JSON subtitle responses in memory (with chunked-stream peeking so video chunks are never buffered), renders a synced overlay matching the player's own font/color/size/position, and auto-hides the site's unshifted duplicate copy.
- **Works inside cross-origin `<iframe>` embeds** with fullscreen-safe toast notifications and a **Force overlay mode** toggle.
- **100% private & free:** zero external servers, zero telemetry, zero ads, zero audio recording. See [PRIVACY.md](PRIVACY.md).

## Install (30 seconds)

1. Download **`subtitle-timing-shift-v*.zip`** from the **[Latest Release](https://github.com/pokemonepisodes70-ops/subtitle-timing-shift/releases/latest)** and unzip it.
2. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Turn on **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the unzipped extension folder.
5. Refresh any open video tab.

## Keyboard Shortcuts & Controls

- **`Alt + Shift + S`** — Start or stop **Auto-Sync** *(if unassigned after updating, set it at `chrome://extensions/shortcuts` or `brave://extensions/shortcuts`)*
- **`[` / `]`** *(tap or hold continuously)* — Shift subtitles **-0.2 s** (earlier) / **+0.2 s** (later)
- **`Shift` + `[` / `]`** — Shift **-1.0 s** / **+1.0 s**
- **`Alt` + `[` / `]`** — Shift **-0.05 s** / **+0.05 s**
- **`\`** — Reset offset and FPS rate to `0.00 s` / `1.000×`
- **Search range dropdown:** `±15 s`, `±30 s`, or `±60 s`
- **Position slider (`4%–30%`):** fine-tune vertical height in overlay mode
- **Force overlay mode:** available in the popup if a site exposes `video.textTracks` but ignores in-place cue shifts

*(Using any manual hotkey or button stops an active Auto-Sync run.)*

## Limitations

- Works on HTML5 `<track>` / `video.textTracks` players (including `hidden` tracks) and custom JS players that fetch `.vtt`/`.srt`/`.ass`/`.ttml`/JSON subtitles. Newly buffered HLS/DASH subtitle cues stay shifted automatically.
- Cannot shift **burned-in** (hard-coded) subtitles or subtitle files decoded inside Web Workers / encrypted binary formats.
- DRM-protected players (e.g., Netflix, Disney+) may block tab audio capture; Auto-Sync requires non-DRM audio with clear dialogue and pauses.
- Episodes with **commercial / act-break cuts** (sudden offset jumps at fade-to-blacks) need a subtitle file matched to the same rip, or a quick long-press `[` / `]` or `Alt + Shift + S` re-lock after the cut.

## License

[MIT](LICENSE) © 2027 [pokemonepisodes70-ops](https://github.com/pokemonepisodes70-ops)
