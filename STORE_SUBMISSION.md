# Store Submission Copy-Paste Guide

Upload zip:
`C:\Users\Kartik Gupta\.gemini\antigravity\scratch\subtitle-timing-shift-v1.2.0.zip`

## 1. Where to publish
- **Chrome Web Store** (one-time $5 developer fee): https://chrome.google.com/webstore/devconsole
- **Microsoft Edge Add-ons** ($0 free developer account): https://partner.microsoft.com/dashboard/microsoftedge

*(Use the exact same `.zip` file for both stores.)*

## 2. Host your Privacy Policy (free)
1. Go to https://gist.github.com/ (or create a public GitHub repo).
2. Paste `PRIVACY.md` (contact link already set to `https://github.com/pokemonepisodes70-ops`), publish it publicly, and paste its URL into the store's **Privacy Policy URL** field.

## 3. Store Listing Fields
- **Name:** `Subtitle Timing Shift`
- **Short description (already in `manifest.json`):**
  `Auto-sync or shift any site's HTML5 subtitles locally using live audio analysis. Works inside iframes. Free, no API keys.`
- **Category:** `Accessibility` (or `Productivity` / `Tools`)
- **Language:** `English`
- **Full description:**
  > Fix out-of-sync subtitles on any HTML5 video site—without downloading `.srt` files, creating accounts, or paying for APIs.
  >
  > **Auto-Sync (100% local, zero uploads):**
  > - Click **Auto-Sync** or press `Alt+Shift+S` during dialogue.
  > - Analyzes the tab's live speech-band audio locally and matches it against the site's own HTML5 subtitle cue timeline.
  > - Uses z-score and split-half verification before shifting, so it refuses to lock onto random noise.
  > - Stops capturing audio automatically as soon as it locks (returning CPU usage to 0%).
  >
  > **Instant Manual Controls:**
  > - `[` / `]` — Shift subtitles `-0.2 s` / `+0.2 s`
  > - `Shift + [` / `]` — Shift `-1.0 s` / `+1.0 s`
  > - `Alt + [` / `]` — Shift `-0.05 s` / `+0.05 s`
  > - `\` — Reset offset to `0.00 s`
  > - On-screen toast works even in fullscreen mode.
  >
  > **Works inside embedded players:** Supports standard HTML5 `<track>` subtitles and players backed by `video.textTracks` (including `hidden` tracks used by Video.js, Plyr, HLS.js, Shaka, and cross-origin `<iframe>` embeds). Newly buffered HLS/DASH subtitle cues stay shifted automatically.
  >
  > **Privacy:** Everything runs strictly inside your browser. Zero external servers, zero tracking, zero ads, and zero audio recording.
  >
  > **Limitations:** Cannot shift burned-in subtitles, custom JS-only caption overlays that do not expose `video.textTracks`, or DRM-blocked audio capture.

## 4. Assets
- **Icon (128×128):** `icons/icon128.png`
- **Screenshot (1280×800, 24-bit PNG, no alpha):** `store/screenshot-1280x800.png`
  *(You can also add a real screenshot from your browser at 1280×800 or 640×400 for even stronger store trust.)*

## 5. Chrome Web Store Privacy Tab — Copy-Paste Answers

- **Single purpose:**
  > Adjust and automatically synchronize the timing of HTML5 video subtitle tracks (`video.textTracks`) on web pages at the user's request.

- **`activeTab` justification:**
  > Lets the extension popup and the `Alt+Shift+S` shortcut inspect caption tracks, apply timing shifts, and start user-initiated Auto-Sync on the currently active tab.

- **`tabCapture` justification:**
  > Used strictly when the user clicks Auto-Sync or presses `Alt+Shift+S` to temporarily analyze the active tab's audio locally and align HTML5 subtitle timing with spoken dialogue. Audio is piped back to the user's speakers so the tab is not muted, is never recorded or transmitted, and capture stops automatically once sync locks or ends.

- **`offscreen` justification:**
  > Hosts the temporary Manifest V3 Web Audio API analyzer document required to consume the `tabCapture` stream locally during Auto-Sync and play the audio back to the user's speakers without muting the tab.

- **Host permissions / `<all_urls>` content script justification:**
  > Users encounter out-of-sync HTML5 subtitles across arbitrary streaming websites, and many sites embed their video player inside cross-origin `<iframe>` elements. Injecting the lightweight content script across all URLs and frames lets the user adjust native `video.textTracks` timing and use `[` / `]` hotkeys on any page where they watch video. No page data is collected or sent anywhere.

- **Remote code?**
  > **No** — all JavaScript is bundled locally in the extension package.

- **Data usage certification:**
  > Check **none** of the data collection boxes. Subtitle Timing Shift does not collect, store, transmit, or sell any user data.
