# Privacy Policy — Subtitle Timing Shift

**Last updated:** December 30, 2026

**Subtitle Timing Shift** processes everything **100% locally on your device**. It does **not** collect, store, transmit, or sell any personal data.

## What the extension accesses (locally only)
- **Active tab audio (only when you trigger Auto-Sync):** When you click **Auto-Sync** or press `Alt+Shift+S`, the extension uses `chrome.tabCapture` and an offscreen Web Audio API document to measure speech-band energy (`300–3400 Hz`) in real time while piping audio directly back to your speakers. Audio is **never recorded, saved to disk, transcribed, or sent over the network**. Capture stops automatically once sync locks, times out, you click Stop, you press a manual hotkey, or the tab closes/navigates.
- **HTML5 video caption tracks (`video.textTracks`):** The content script reads cue timestamps and filters pure non-speech tags (e.g., `[music]`) strictly in memory to shift timing earlier or later at your request. It does not store or transmit subtitle text or viewing history.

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
