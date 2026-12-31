# Privacy Policy — Subtitle Timing Shift

**Last updated:** December 30, 2026

**Subtitle Timing Shift** processes everything **100% locally on your device**. It does **not** collect, store, transmit, or sell any personal data.

## What the extension accesses (locally only)
- **Active tab audio (only when you trigger Auto-Sync):** When you click **Auto-Sync** or press `Alt+Shift+S`, the extension uses `chrome.tabCapture` and an offscreen Web Audio API document to measure speech-band energy (`300–3400 Hz`) in real time while piping audio directly back to your speakers. Audio is **never recorded, saved to disk, transcribed, or sent over the network**. Capture stops automatically once sync locks, times out, you click Stop, you press a manual hotkey, or the tab closes/navigates.
- **Subtitle tracks (`video.textTracks` & in-memory subtitle responses):** The extension reads cue timestamps from native HTML5 caption tracks or—for custom JS video players that do not expose `video.textTracks`—reads cloned subtitle file responses (`.vtt`, `.srt`, `.ass`, `.ttml`, JSON arrays) strictly in memory to shift timing earlier/later and run local Auto-Sync. It does **not** alter network requests, and does **not** store or transmit subtitle text, URLs, or viewing history.

## What we do NOT do
- No external servers or API calls
- No analytics, telemetry, cookies, or tracking
- No accounts, logins, or advertising
- No persistent storage of websites visited, media titles, audio, or subtitles

## Permissions used
- `activeTab`: Allows the popup and Auto-Sync command to interact with the tab you actively invoked the extension on.
- `tabCapture`: Captures tab audio strictly during a user-initiated Auto-Sync run to align subtitle timing with dialogue.
- `offscreen`: Hosts the temporary Web Audio API analyzer required in Manifest V3 so audio can be analyzed locally and played back cleanly without muting the tab.
- `<all_urls>` content script (`all_frames: true`): Allows shifting native HTML5 `<track>` subtitles on any streaming site, including video players embedded inside cross-origin `<iframe>` elements.

## Contact
If you have questions about this policy, reach out via GitHub: https://github.com/pokemonepisodes70-ops
