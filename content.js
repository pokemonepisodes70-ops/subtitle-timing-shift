(() => {
  'use strict';

  if (window.__subtitleTimingShiftLoaded) return;
  window.__subtitleTimingShiftLoaded = true;

  const FINE_STEP_MS = 50;
  const NORMAL_STEP_MS = 200;
  const COARSE_STEP_MS = 1000;
  const TOAST_ID = '__sts_toast__';
  const OVERLAY_ID = '__sts_overlay__';
  const RESYNC_INTERVAL_MS = 600;
  const TICK_INTERVAL_MS = 100;
  const OVERLAY_INTERVAL_MS = 120;
  const DOM_OBSERVER_DEBOUNCE_MS = 150;
  const VIDEO_CACHE_TTL_MS = 2000;
  const CAPTION_KINDS = new Set(['', 'subtitles', 'captions']);
  const INTERACTIVE_SEL = 'button, input, select, textarea, video, audio, svg, a, iframe';

  let offsetMs = 0;
  let subRate = 1; // videoTime = origTime * subRate + offsetMs/1000
  let syncPointA = null; // { t, orig }
  let toastTimer = null;
  let resyncTimer = null;
  let tickTimer = null;
  let tickSessionId = null;
  let overlayTimer = null;
  let domObserver = null;
  let domDebounceTimer = null;
  let mutatingSelf = false;
  let trackMatchTick = 0;
  let lastDomHideScanAt = 0;
  let lastExportedCueCount = 0;
  let cachedVideos = [];
  let cachedVideosAt = 0;

  const originalCues = new WeakMap(); // TextTrackCue -> { start, end }
  const boundTracks = new WeakSet();
  const boundVideos = new WeakSet();

  // Captured custom JS player tracks: key -> { key, label, format, cues, cueKeys, domHits, updatedAt }
  const capturedTracks = new Map();
  let selectedTrackKey = null;
  let manualTrackSelected = false;
  let hideSiteCaptions = true;
  let forceOverlayMode = false;
  let nativeOverlayCache = { track: null, count: 0, cues: [] };
  const VOLATILE_QUERY_PARAMS = new Set([
    'play',
    'autoplay',
    't',
    'time',
    'pos',
    'resume',
    'start',
    'muted',
  ]);

  function getEpisodeKey() {
    try {
      const u = new URL(location.href);
      const kept = [];
      u.searchParams.forEach((v, k) => {
        if (!VOLATILE_QUERY_PARAMS.has(k.toLowerCase())) {
          kept.push([k, v]);
        }
      });
      kept.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
      const qs = kept.map(([k, v]) => `${k}=${v}`).join('&');
      return `${u.origin}${u.pathname}${qs ? '?' + qs : ''}`;
    } catch (_) {
      return location.href.split('#')[0].split('?')[0];
    }
  }

  let customBottomPct = null; // null = auto (clamped 9-14%, default 12%)
  let lastPageUrl = getEpisodeKey();

  const savedStyles = new WeakMap(); // Element -> { opacity, opacityP, visibility, visibilityP }
  const hiddenElements = new Set(); // Elements currently hidden by us
  const verifiedCaptionEls = new Set(); // Confirmed caption containers
  let capturedStyle = null; // Cloned visual style from site's own caption element

  function formatOffset(ms) {
    const sign = ms > 0 ? '+' : '';
    if (ms === 0) return '0.00 s';
    return `${sign}${(ms / 1000).toFixed(2)} s`;
  }

  function normalizeText(str) {
    if (!str) return '';
    return String(str)
      .toLowerCase()
      .replace(/[^a-z0-9\u00c0-\uffff]+/g, ' ')
      .trim();
  }

  function isTypingTarget(target) {
    if (!target || !(target instanceof Element)) return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    return false;
  }

  function collectVideos(root, out = []) {
    if (!root || !root.querySelectorAll) return out;
    const videos = root.querySelectorAll('video');
    for (let i = 0; i < videos.length; i++) {
      out.push(videos[i]);
    }
    const elements = root.querySelectorAll('*');
    for (let i = 0; i < elements.length; i++) {
      const sr = elements[i].shadowRoot;
      if (sr) collectVideos(sr, out);
    }
    return out;
  }

  function getAllVideos(forceRefresh = false) {
    const now = Date.now();
    if (
      !forceRefresh &&
      cachedVideos.length > 0 &&
      now - cachedVideosAt < VIDEO_CACHE_TTL_MS &&
      cachedVideos.every((v) => v && v.isConnected !== false)
    ) {
      return cachedVideos;
    }
    cachedVideos = collectVideos(document, []);
    cachedVideosAt = now;
    return cachedVideos;
  }

  function isCaptionTrack(track) {
    if (!track) return false;
    const kind = (track.kind || '').toLowerCase();
    return CAPTION_KINDS.has(kind);
  }

  function getOrigTimes(cue) {
    if (!originalCues.has(cue)) {
      originalCues.set(cue, { start: cue.startTime, end: cue.endTime });
    }
    return originalCues.get(cue);
  }

  function isPureNonSpeechText(raw) {
    if (typeof raw !== 'string' || !raw) return false;
    const stripped = raw
      .replace(/<[^>]*>/g, '')
      .replace(/\{[^}]*\}/g, '')
      .trim();
    if (!stripped) return true;
    if (/^[♪♫\s]+$/.test(stripped)) return true;
    if (/^[♪♫][\s\S]*[♪♫]$/.test(stripped)) return true;
    if (/^(\[[^\]]*\]|\([^)]*\)|[♪♫\-–—\s])+$/.test(stripped)) return true;
    return false;
  }

  function shiftCueSafely(cue, newStart, newEnd) {
    const start = Math.max(0, newStart);
    const end = Math.max(0, newEnd);
    const clampedEnd = end >= start ? end : start;

    if (
      Math.abs(cue.startTime - start) < 0.0005 &&
      Math.abs(cue.endTime - clampedEnd) < 0.0005
    ) {
      return false;
    }

    try {
      if (start >= cue.endTime) {
        cue.endTime = clampedEnd;
        cue.startTime = start;
      } else {
        cue.startTime = start;
        cue.endTime = clampedEnd;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function applyOffsetToTrack(track, forceZeroPass = false) {
    if (!isCaptionTrack(track)) return 0;
    if (track.mode === 'disabled') return 0;
    const cueList = track.cues;
    if (!cueList || cueList.length === 0) return 0;

    if (offsetMs === 0 && Math.abs(subRate - 1) < 1e-5 && !forceZeroPass) return cueList.length;

    const cues = Array.from(cueList);
    const shiftSec = offsetMs / 1000;

    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      const orig = getOrigTimes(cue);
      const rawStart = orig.start * subRate + shiftSec;
      const rawEnd = orig.end * subRate + shiftSec;

      if (rawEnd <= 0) {
        shiftCueSafely(cue, 0, 0);
      } else {
        shiftCueSafely(cue, rawStart, rawEnd);
      }
    }

    return cues.length;
  }

  function isTransformActive() {
    return offsetMs !== 0 || Math.abs(subRate - 1) >= 1e-5;
  }

  function formatClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function bindTrackEvents(track) {
    if (!track || boundTracks.has(track)) return;
    boundTracks.add(track);
    track.addEventListener('cuechange', () => {
      if (isTransformActive()) {
        applyOffsetToTrack(track);
      }
    });
  }

  function bindVideoEvents(video) {
    if (!video || boundVideos.has(video)) return;
    boundVideos.add(video);

    const tracks = video.textTracks;
    if (tracks) {
      tracks.addEventListener('addtrack', (e) => {
        if (e.track) {
          bindTrackEvents(e.track);
          if (isTransformActive()) applyOffsetToTrack(e.track);
        }
      });
      tracks.addEventListener('change', () => {
        if (isTransformActive()) applyOffsetToAll(false);
      });
    }

    video.addEventListener('loadedmetadata', () => {
      if (isTransformActive()) applyOffsetToAll(false);
    });
  }

  function countNativeStats(videos) {
    let captionTracks = 0;
    let activeTracks = 0;
    let totalCues = 0;

    for (let i = 0; i < videos.length; i++) {
      const tracks = videos[i].textTracks;
      if (!tracks) continue;
      for (let j = 0; j < tracks.length; j++) {
        const track = tracks[j];
        if (!isCaptionTrack(track)) continue;
        captionTracks++;
        if (track.mode !== 'disabled') {
          activeTracks++;
          if (track.cues) totalCues += track.cues.length;
        }
      }
    }

    return { captionTracks, activeTracks, totalCues };
  }

  function getSelectedCapturedTrack() {
    if (selectedTrackKey && capturedTracks.has(selectedTrackKey)) {
      return capturedTracks.get(selectedTrackKey);
    }
    let best = null;
    for (const tr of capturedTracks.values()) {
      if (
        !best ||
        tr.domHits > best.domHits ||
        (tr.domHits === best.domHits && tr.cues.length > best.cues.length)
      ) {
        best = tr;
      }
    }
    if (best) selectedTrackKey = best.key;
    return best;
  }

  function pickPrimaryVideo() {
    const videos = getAllVideos();
    if (videos.length === 0) return null;
    let best = videos[0];
    let bestArea = 0;
    for (let i = 0; i < videos.length; i++) {
      const v = videos[i];
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      const isPlaying = !v.paused && !v.ended;
      const bestPlaying = !best.paused && !best.ended;
      if ((isPlaying && !bestPlaying && area > 20000) || (isPlaying === bestPlaying && area > bestArea)) {
        best = v;
        bestArea = area;
      }
    }
    return best;
  }

  function getActiveCuesForTrack(track, tSec, padSec = 0) {
    if (!track || !track.cues.length) return [];
    const out = [];
    const cues = track.cues;
    for (let i = 0; i < cues.length; i++) {
      const c = cues[i];
      if (c.start - padSec <= tSec && tSec <= c.end + padSec) {
        out.push(c);
      } else if (c.start - padSec > tSec) {
        break;
      }
    }
    return out;
  }

  function hideElement(el) {
    if (!el || hiddenElements.has(el)) return;
    mutatingSelf = true;
    try {
      savedStyles.set(el, {
        opacity: el.style.getPropertyValue('opacity'),
        opacityP: el.style.getPropertyPriority('opacity'),
        visibility: el.style.getPropertyValue('visibility'),
        visibilityP: el.style.getPropertyPriority('visibility'),
      });
      el.style.setProperty('opacity', '0', 'important');
      el.style.setProperty('visibility', 'hidden', 'important');
      hiddenElements.add(el);
    } finally {
      mutatingSelf = false;
    }
  }

  function restoreElement(el) {
    if (!el || !hiddenElements.has(el)) return;
    mutatingSelf = true;
    try {
      const prev = savedStyles.get(el);
      if (prev && prev.opacity) {
        el.style.setProperty('opacity', prev.opacity, prev.opacityP || '');
      } else {
        el.style.removeProperty('opacity');
      }
      if (prev && prev.visibility) {
        el.style.setProperty('visibility', prev.visibility, prev.visibilityP || '');
      } else {
        el.style.removeProperty('visibility');
      }
      hiddenElements.delete(el);
    } finally {
      mutatingSelf = false;
    }
  }

  function restoreAllHiddenElements() {
    if (hiddenElements.size === 0) return;
    mutatingSelf = true;
    try {
      for (const el of hiddenElements) {
        const prev = savedStyles.get(el);
        if (prev && prev.opacity) {
          el.style.setProperty('opacity', prev.opacity, prev.opacityP || '');
        } else {
          el.style.removeProperty('opacity');
        }
        if (prev && prev.visibility) {
          el.style.setProperty('visibility', prev.visibility, prev.visibilityP || '');
        } else {
          el.style.removeProperty('visibility');
        }
      }
      hiddenElements.clear();
    } finally {
      mutatingSelf = false;
    }
  }

  function rectsOverlap(a, b) {
    return a.width > 0 && a.height > 0 && a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
  }

  function hasOnlyCaptionLikeClass(el) {
    const cls = typeof el.className === 'string' ? el.className : '';
    const testId = el.getAttribute ? el.getAttribute('data-testid') || '' : '';
    const role = el.getAttribute ? el.getAttribute('role') || '' : '';
    return /subtitle|caption|cue|vtt|srt|sub-?text|sub-?overlay|cc-?text/i.test(
      `${cls} ${testId} ${role}`
    );
  }

  function findMatchingSiteCaptionElements(video, cueNorms) {
    if (!video || cueNorms.length === 0) return [];
    const vRect = video.getBoundingClientRect();
    if (vRect.width < 100 || vRect.height < 60) return [];

    // Scan the full fullscreen container or document body so sibling overlay divs
    // outside the video's immediate 100%x100% wrapper are never missed.
    const scope =
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.body ||
      document.documentElement;
    if (!scope) return [];

    const cueCompacts = cueNorms.map((cn) => cn.replace(/\s+/g, ''));
    const candidates = [];

    function scan(root) {
      if (!root || !root.querySelectorAll) return;
      const els = root.querySelectorAll('*');
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        if (el.shadowRoot) scan(el.shadowRoot);
        if (el.id === OVERLAY_ID || el.id === TOAST_ID) continue;
        if (el.closest && (el.closest(`#${OVERLAY_ID}`) || el.closest(`#${TOAST_ID}`))) continue;

        const tag = el.tagName;
        if (
          tag === 'HTML' ||
          tag === 'BODY' ||
          tag === 'VIDEO' ||
          tag === 'AUDIO' ||
          tag === 'SCRIPT' ||
          tag === 'STYLE' ||
          tag === 'SVG' ||
          tag === 'PATH' ||
          tag === 'BUTTON' ||
          tag === 'INPUT' ||
          tag === 'SELECT' ||
          tag === 'A'
        ) {
          continue;
        }
        if (el.querySelector && el.querySelector(INTERACTIVE_SEL)) continue;

        const text = el.textContent;
        if (!text || text.length > 420) continue;
        const norm = normalizeText(text);
        if (norm.length < 2) continue;

        let matched = false;
        const normCompact = norm.replace(/\s+/g, '');
        for (let k = 0; k < cueNorms.length; k++) {
          const cn = cueNorms[k];
          if (!cn) continue;
          const cnCompact = cueCompacts[k];
          if (norm === cn || (normCompact.length >= 2 && normCompact === cnCompact)) {
            matched = true;
            break;
          }
          if (norm.length >= 4 && cn.includes(norm)) {
            matched = true;
            break;
          }
          if (normCompact.length >= 4 && cnCompact.includes(normCompact)) {
            matched = true;
            break;
          }
          if (cn.length >= 5 && norm.includes(cn) && norm.length <= cn.length * 1.45 + 16) {
            matched = true;
            break;
          }
        }
        if (!matched) continue;

        const r = el.getBoundingClientRect();
        // Allow full-height inset-0 subtitle wrappers too (already safe via INTERACTIVE_SEL
        // + strict cue-text match above).
        if (r.width === 0 || r.height === 0) continue;
        if (r.height > vRect.height * 1.2 || !rectsOverlap(r, vRect)) continue;
        candidates.push(el);
      }
    }

    scan(scope);
    return candidates;
  }

  function getToastHost() {
    return (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.documentElement
    );
  }

  function removeOverlay() {
    const el = document.getElementById(OVERLAY_ID);
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function measureRenderedLineHeight(el) {
    try {
      const range = document.createRange();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const tops = [];
      let totalH = 0;
      let count = 0;
      let node;
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue;
        range.selectNodeContents(node);
        const rects = range.getClientRects();
        for (let i = 0; i < rects.length; i++) {
          const rect = rects[i];
          if (rect.width < 2 || rect.height < 8) continue;
          // Group rects on the same visual line.
          const sameLine = tops.some((y) => Math.abs(y - rect.top) < rect.height * 0.45);
          if (!sameLine) {
            tops.push(rect.top);
            totalH += rect.height;
            count++;
          }
        }
      }
      return count > 0 ? totalH / count : 0;
    } catch (_) {
      return 0;
    }
  }

  function hasDirectText(el) {
    if (!el || !el.childNodes) return false;
    for (let i = 0; i < el.childNodes.length; i++) {
      const n = el.childNodes[i];
      if (n.nodeType === 3 && n.nodeValue && n.nodeValue.trim()) return true;
    }
    return false;
  }

  function colorLuminance(cssColor) {
    if (!cssColor || typeof cssColor !== 'string') return 255;
    const m = cssColor.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return 255;
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    if (a < 0.2) return 255;
    return 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]);
  }

  function hasLightBackground(bg) {
    if (!bg || bg === 'transparent') return false;
    const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return false;
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    if (a < 0.45) return false;
    return 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]) > 140;
  }

  function captureStyleFromElements(video, matchedEls) {
    if (capturedStyle || !video || !matchedEls || matchedEls.length === 0) return;
    const vRect = video.getBoundingClientRect();
    if (vRect.width < 100 || vRect.height < 60) return;

    // Prefer tight visible elements with direct text nodes and largest legible rendered font.
    let best = null;
    let bestPriority = -Infinity;
    for (let i = 0; i < matchedEls.length; i++) {
      const el = matchedEls[i];
      if (!el.isConnected || hiddenElements.has(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const cs = window.getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) {
        continue;
      }
      const cssFs = parseFloat(cs.fontSize);
      if (!Number.isFinite(cssFs) || cssFs < 10 || cssFs > 120) continue;

      // Measure actual on-screen text height so CSS transform: scale() / zoom are captured!
      const renderedLineH = measureRenderedLineHeight(el);
      let lineHeightRatio = 1.25;
      if (cs.lineHeight && cs.lineHeight.endsWith('px')) {
        const lhPx = parseFloat(cs.lineHeight);
        if (Number.isFinite(lhPx) && lhPx > 0 && cssFs > 0) {
          lineHeightRatio = Math.max(1.05, Math.min(1.65, lhPx / cssFs));
        }
      }
      const visualFs =
        renderedLineH > 0
          ? Math.max(cssFs, renderedLineH / lineHeightRatio)
          : cssFs;

      const direct = hasDirectText(el) ? 1000 : 0;
      const tight = r.height <= vRect.height * 0.42 ? 200 : 0;
      const score = direct + tight + visualFs - r.width * r.height * 0.0001;

      if (score > bestPriority) {
        bestPriority = score;
        best = { el, r, cs, visualFs, lineHeightRatio };
      }
    }
    if (!best) return;

    const { r, cs, visualFs, lineHeightRatio } = best;
    const isTight = r.height <= vRect.height * 0.42;
    const bg = cs.backgroundColor || '';
    const hasBg =
      isTight &&
      bg &&
      bg !== 'transparent' &&
      !/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)/i.test(bg);

    // Guard against unscaled tiny defaults (e.g., 16px on 1080p) and oversized zoom.
    const rawRatio = visualFs / vRect.height;
    const fontSizeRatio = Math.max(0.034, Math.min(0.050, rawRatio));

    const rawBottomRatio = (vRect.bottom - r.bottom) / vRect.height;
    // Ignore hover-controls lift (e.g., 24%); keep natural resting subtitle zone (9%–14%).
    const bottomRatio =
      isTight && Number.isFinite(rawBottomRatio) && rawBottomRatio >= 0.09 && rawBottomRatio <= 0.14
        ? rawBottomRatio
        : 0.12;

    const rawColor = cs.color || '#ffffff';
    const rawLum = colorLuminance(rawColor);
    const hasLightBg = hasBg && hasLightBackground(bg);
    const suspiciousDarkText = rawLum < 115 && !hasLightBg;
    const safeColor = suspiciousDarkText ? '#ffffff' : rawColor;

    const defaultShadow =
      '0 0 4px rgba(0,0,0,0.95), 0 2px 6px rgba(0,0,0,0.95), 1px 1px 2px rgba(0,0,0,0.95), -1px -1px 2px rgba(0,0,0,0.95)';
    const rawShadow = cs.textShadow && cs.textShadow !== 'none' ? cs.textShadow : '';
    const safeShadow = suspiciousDarkText
      ? defaultShadow
      : rawShadow || (hasLightBg ? 'none' : defaultShadow);

    capturedStyle = {
      fontFamily: suspiciousDarkText
        ? 'system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif'
        : cs.fontFamily || '',
      fontSizeRatio,
      fontWeight: suspiciousDarkText ? '500' : cs.fontWeight || '500',
      fontStyle: cs.fontStyle || 'normal',
      lineHeight: String(+lineHeightRatio.toFixed(3)),
      letterSpacing: cs.letterSpacing || 'normal',
      color: safeColor,
      textShadow: safeShadow,
      webkitTextStroke: suspiciousDarkText ? '' : cs.webkitTextStroke || '',
      webkitTextStrokeWidth: suspiciousDarkText ? '' : cs.webkitTextStrokeWidth || '',
      webkitTextStrokeColor: suspiciousDarkText ? '' : cs.webkitTextStrokeColor || '',
      textAlign: cs.textAlign === 'left' || cs.textAlign === 'right' ? cs.textAlign : 'center',
      textTransform: cs.textTransform || 'none',
      backgroundColor: hasBg ? bg : 'transparent',
      padding: hasBg ? cs.padding : '2px 10px',
      borderRadius: hasBg ? cs.borderRadius : '0px',
      bottomRatio,
    };
  }

  function renderOverlay(video, text) {
    mutatingSelf = true;
    try {
      if (!video || !text) {
        removeOverlay();
        return;
      }
      const host = getToastHost();
      if (!host) return;

      let el = document.getElementById(OVERLAY_ID);
      if (!el) {
        el = document.createElement('div');
        el.id = OVERLAY_ID;
        Object.assign(el.style, {
          position: 'fixed',
          zIndex: '2147483645',
          pointerEvents: 'none',
          whiteSpace: 'pre-wrap',
          boxSizing: 'border-box',
        });
      }
      if (el.parentNode !== host) {
        host.appendChild(el);
      }

      const r = video.getBoundingClientRect();
      const s = capturedStyle;
      const lineCount = text.split('\n').length;
      const multiLineScale = lineCount >= 4 ? 0.82 : lineCount === 3 ? 0.90 : 1;

      if (s) {
        const fontSize = Math.max(
          16,
          Math.min(54, Math.round(r.height * s.fontSizeRatio * multiLineScale))
        );
        const bottomRatio =
          customBottomPct !== null ? customBottomPct / 100 : s.bottomRatio;
        const bottomPad = Math.max(20, Math.round(r.height * bottomRatio));
        el.style.fontFamily = s.fontFamily;
        el.style.fontSize = `${fontSize}px`;
        el.style.fontWeight = s.fontWeight;
        el.style.fontStyle = s.fontStyle;
        el.style.lineHeight = s.lineHeight;
        el.style.letterSpacing = s.letterSpacing;
        el.style.color = s.color;
        el.style.textShadow = s.textShadow;
        el.style.webkitTextStroke = s.webkitTextStroke;
        el.style.webkitTextStrokeWidth = s.webkitTextStrokeWidth;
        el.style.webkitTextStrokeColor = s.webkitTextStrokeColor;
        el.style.paintOrder = 'stroke fill';
        el.style.textAlign = s.textAlign;
        el.style.textTransform = s.textTransform;
        el.style.backgroundColor = s.backgroundColor;
        el.style.padding = s.padding;
        el.style.borderRadius = s.borderRadius;
        el.style.top = `${Math.round(r.bottom - bottomPad)}px`;
      } else {
        const fontSize = Math.max(16, Math.min(44, Math.round(r.height * 0.045)));
        const bottomRatio = customBottomPct !== null ? customBottomPct / 100 : 0.12;
        const bottomPad = Math.max(20, Math.round(r.height * bottomRatio));
        el.style.fontFamily =
          'system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
        el.style.fontSize = `${fontSize}px`;
        el.style.fontWeight = '600';
        el.style.fontStyle = 'normal';
        el.style.lineHeight = '1.28';
        el.style.letterSpacing = 'normal';
        el.style.color = '#ffffff';
        el.style.textShadow =
          '0 0 4px rgba(0,0,0,0.95), 0 2px 6px rgba(0,0,0,0.95), 1px 1px 2px rgba(0,0,0,0.95), -1px -1px 2px rgba(0,0,0,0.95)';
        el.style.webkitTextStroke = '';
        el.style.textAlign = 'center';
        el.style.textTransform = 'none';
        el.style.backgroundColor = 'transparent';
        el.style.padding = '2px 10px';
        el.style.borderRadius = '0px';
        el.style.top = `${Math.round(r.bottom - bottomPad)}px`;
      }

      const maxW = Math.max(280, Math.round(r.width * 0.88));
      el.style.left = `${Math.round(r.left + r.width / 2)}px`;
      el.style.transform = 'translate(-50%, -100%)';
      // width: max-content prevents position:fixed left:50% from shrinking box to 50% width.
      el.style.width = 'max-content';
      el.style.maxWidth = `${maxW}px`;
      el.style.textWrap = 'balance';
      if (el.textContent !== text) {
        el.textContent = text;
      }
    } finally {
      mutatingSelf = false;
    }
  }

  function autoDetectActiveCapturedTrack(video) {
    if (!video || capturedTracks.size === 0) return;
    const t = video.currentTime || 0;
    for (const tr of capturedTracks.values()) {
      const cues = getActiveCuesForTrack(tr, t, 0.25);
      if (cues.length === 0) continue;
      const norms = cues.map((c) => normalizeText(c.text)).filter((s) => s.length >= 4);
      if (norms.length === 0) continue;
      const matches = findMatchingSiteCaptionElements(video, norms);
      if (matches.length > 0) {
        if (!capturedStyle) {
          captureStyleFromElements(video, matches);
        }
        if (capturedTracks.size > 1 && !manualTrackSelected) {
          tr.domHits += 1;
          if (!selectedTrackKey || tr.domHits >= (capturedTracks.get(selectedTrackKey)?.domHits || 0)) {
            selectedTrackKey = tr.key;
          }
        }
      }
    }
  }

  function reflowCueBlock(block) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length <= 1) return lines.join('');
    // Preserve deliberate speaker/lyric line breaks.
    const out = [lines[0]];
    for (let i = 1; i < lines.length; i++) {
      if (/^[-–—♪♫]/.test(lines[i])) {
        out.push(lines[i]);
      } else {
        out[out.length - 1] += ` ${lines[i]}`;
      }
    }
    return out.join('\n');
  }

  function resetForSpaNavigation() {
    removeOverlay();
    restoreAllHiddenElements();
    verifiedCaptionEls.clear();
    capturedTracks.clear();
    selectedTrackKey = null;
    manualTrackSelected = false;
    capturedStyle = null;
    nativeOverlayCache = { track: null, count: 0, cues: [] };
    cachedVideos = [];
    cachedVideosAt = 0;
    offsetMs = 0;
    subRate = 1;
    syncPointA = null;
    ensureOverlayLoop();
    ensureResyncLoop();
  }

  function checkSpaNavigation() {
    const key = getEpisodeKey();
    if (key !== lastPageUrl) {
      lastPageUrl = key;
      resetForSpaNavigation();
      return true;
    }
    return false;
  }

  function getNativeOverlayTrack(videos) {
    let bestTrack = null;
    let bestCount = 0;
    for (let i = 0; i < videos.length; i++) {
      const tracks = videos[i].textTracks;
      if (!tracks) continue;
      for (let j = 0; j < tracks.length; j++) {
        const track = tracks[j];
        if (!isCaptionTrack(track) || track.mode === 'disabled' || !track.cues) continue;
        if (track.cues.length > bestCount) {
          bestCount = track.cues.length;
          bestTrack = track;
        }
      }
    }
    if (!bestTrack || bestCount === 0) return null;

    // Real O(1) cache: skip copying & sorting all cues unless track or cue count changed!
    if (nativeOverlayCache.track === bestTrack && nativeOverlayCache.count === bestCount) {
      return nativeOverlayCache.cues.length > 0
        ? { key: 'native', cues: nativeOverlayCache.cues, format: 'native', domHits: 1 }
        : null;
    }

    const snap = Array.from(bestTrack.cues);
    const list = [];
    for (let k = 0; k < snap.length; k++) {
      const cue = snap[k];
      const orig = getOrigTimes(cue);
      const rawText = typeof cue.text === 'string' ? cue.text : '';
      const text = rawText.replace(/<[^>]*>/g, '').trim();
      if (orig.end > orig.start && text) {
        list.push({ start: orig.start, end: orig.end, text });
      }
    }
    list.sort((a, b) => a.start - b.start);
    nativeOverlayCache = { track: bestTrack, count: bestCount, cues: list };
    return list.length > 0
      ? { key: 'native', cues: list, format: 'native', domHits: 1 }
      : null;
  }

  function updateCapturedOverlayAndHiding() {
    if (checkSpaNavigation()) return;
    const videos = getAllVideos();
    const native = countNativeStats(videos);
    const hasNativeCues = native.totalCues > 0;
    const useCaptured = !hasNativeCues && capturedTracks.size > 0;

    const video = pickPrimaryVideo();
    const activeTransform = isTransformActive();

    // Only layer our overlay over a native video.textTracks player when the user
    // explicitly checks "Force overlay mode" (prevents 1-frame transition false triggers
    // from doubling already-shifted native captions).
    const useNativeOverlay = hasNativeCues && forceOverlayMode;
    const useAnyOverlay = useCaptured || useNativeOverlay;

    if (!useAnyOverlay || !activeTransform) {
      removeOverlay();
      restoreAllHiddenElements();
      if (useCaptured && trackMatchTick++ % 10 === 0) {
        autoDetectActiveCapturedTrack(video);
      }
      return;
    }

    if (!video) {
      removeOverlay();
      restoreAllHiddenElements();
      return;
    }

    if (useCaptured && trackMatchTick++ % 12 === 0) {
      autoDetectActiveCapturedTrack(video);
    }

    const track = useNativeOverlay
      ? getNativeOverlayTrack(videos)
      : getSelectedCapturedTrack();
    if (!track) {
      removeOverlay();
      restoreAllHiddenElements();
      return;
    }

    const t = video.currentTime || 0;
    const shiftSec = offsetMs / 1000;

    // 1. Render shifted/scaled subtitle text (inverse of videoTime = orig * subRate + shiftSec).
    const shiftedCues = getActiveCuesForTrack(track, (t - shiftSec) / subRate, 0);
    const uniqueTexts = [];
    const seenNorms = new Set();
    for (let i = 0; i < shiftedCues.length; i++) {
      const txt = dedupeRepeatedCueBlock(shiftedCues[i].text);
      const norm = normalizeText(txt);
      if (!norm || seenNorms.has(norm)) continue;
      seenNorms.add(norm);
      uniqueTexts.push(txt);
    }
    const totalRawLines = uniqueTexts.reduce((sum, txt) => sum + txt.split('\n').length, 0);
    const displayBlocks =
      totalRawLines >= 3 ? uniqueTexts.map(reflowCueBlock) : uniqueTexts;
    const shiftedText = displayBlocks.join('\n').trim();
    renderOverlay(video, shiftedText);

    // 2. Hide the site's original unshifted duplicate subtitle DOM element(s).
    if (!hideSiteCaptions) {
      restoreAllHiddenElements();
      return;
    }

    // Also keep previously verified caption containers hidden if still safe.
    for (const el of Array.from(verifiedCaptionEls)) {
      if (
        !el.isConnected ||
        (el.querySelector && el.querySelector(INTERACTIVE_SEL)) ||
        (el.textContent && el.textContent.length > 420)
      ) {
        restoreElement(el);
        verifiedCaptionEls.delete(el);
        continue;
      }
      hideElement(el);
    }

    const nowScan = Date.now();
    // Skip expensive full-DOM scan if caption container is already verified & hidden,
    // except once every 700 ms as a safety sweep.
    const shouldScanDom =
      verifiedCaptionEls.size === 0 || nowScan - lastDomHideScanAt >= 700;
    if (shouldScanDom) {
      lastDomHideScanAt = nowScan;
      const origCues = getActiveCuesForTrack(track, t, 0.7);
      const origNorms = origCues.map((c) => normalizeText(c.text)).filter((s) => s.length >= 2);
      if (origNorms.length > 0) {
        const matchedEls = findMatchingSiteCaptionElements(video, origNorms);
        // Capture visual styling BEFORE hiding the site's element.
        if (!capturedStyle && matchedEls.length > 0) {
          captureStyleFromElements(video, matchedEls);
        }
        for (let i = 0; i < matchedEls.length; i++) {
          const el = matchedEls[i];
          verifiedCaptionEls.add(el);
          hideElement(el);
          const parent = el.parentElement;
          if (
            parent &&
            parent !== document.body &&
            parent !== document.documentElement &&
            (!parent.querySelector || !parent.querySelector(INTERACTIVE_SEL)) &&
            hasOnlyCaptionLikeClass(parent)
          ) {
            verifiedCaptionEls.add(parent);
            hideElement(parent);
          }
        }
      }
    }
  }

  function ensureDomObserver() {
    const hasAnyOverlay = capturedTracks.size > 0 || forceOverlayMode;
    const needsObserver = hasAnyOverlay && hideSiteCaptions && isTransformActive();
    if (needsObserver && !domObserver && typeof MutationObserver === 'function') {
      domObserver = new MutationObserver(() => {
        if (mutatingSelf || !isTransformActive() || !hideSiteCaptions) return;
        if (domDebounceTimer !== null) return;
        domDebounceTimer = setTimeout(() => {
          domDebounceTimer = null;
          if (mutatingSelf || !isTransformActive() || !hideSiteCaptions) return;
          lastDomHideScanAt = 0;
          updateCapturedOverlayAndHiding();
        }, DOM_OBSERVER_DEBOUNCE_MS);
      });
      domObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    } else if (!needsObserver && domObserver) {
      domObserver.disconnect();
      domObserver = null;
      if (domDebounceTimer !== null) {
        clearTimeout(domDebounceTimer);
        domDebounceTimer = null;
      }
    }
  }

  function ensureOverlayLoop() {
    ensureDomObserver();
    const needsLoop = capturedTracks.size > 0 || isTransformActive() || forceOverlayMode;
    if (needsLoop && overlayTimer === null) {
      overlayTimer = setInterval(updateCapturedOverlayAndHiding, OVERLAY_INTERVAL_MS);
    } else if (!needsLoop && overlayTimer !== null) {
      clearInterval(overlayTimer);
      overlayTimer = null;
    }
  }

  function dedupeRepeatedCueBlock(text) {
    if (!text) return '';
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 2 && lines.length % 2 === 0) {
      const half = lines.length / 2;
      const firstHalf = normalizeText(lines.slice(0, half).join(' '));
      const secondHalf = normalizeText(lines.slice(half).join(' '));
      if (firstHalf && firstHalf === secondHalf) {
        return lines.slice(0, half).join('\n');
      }
    }
    return text;
  }

  function handleInterceptedSubtitles(data) {
    if (!data || !globalThis.SubSyncParser) return;
    checkSpaNavigation();
    const parsed = globalThis.SubSyncParser.parseSubtitles(data.text, data.contentType || '');
    if (!parsed || parsed.cues.length === 0) return;

    const key = globalThis.SubSyncParser.normalizeTrackKey(data.url);
    let tr = capturedTracks.get(key);
    const isFullFile = parsed.cues.length >= 25;
    if (!tr || isFullFile) {
      // Replace track cleanly when a full subtitle file arrives on the same key
      // so two different-timing versions never mix together.
      tr = {
        key,
        label: globalThis.SubSyncParser.guessTrackLabel(data.url, capturedTracks.size),
        format: parsed.format || 'sub',
        cues: [],
        cueKeys: new Set(),
        domHits: 0,
        updatedAt: Date.now(),
      };
      capturedTracks.set(key, tr);
    }

    let added = 0;
    for (let i = 0; i < parsed.cues.length; i++) {
      const rawCue = parsed.cues[i];
      const text = dedupeRepeatedCueBlock(rawCue.text);
      const norm = normalizeText(text);
      if (!norm) continue;
      const dedupeKey = `${Math.round(rawCue.start * 4)}|${Math.round(rawCue.end * 4)}|${norm}`;
      if (tr.cueKeys.has(dedupeKey)) continue;

      // Also skip if an identical-text cue overlaps or touches within 0.5 s.
      let isOverlapDup = false;
      for (let j = tr.cues.length - 1; j >= 0; j--) {
        const existing = tr.cues[j];
        if (existing.end < rawCue.start - 0.5) break;
        if (existing.start > rawCue.end + 0.5) continue;
        if (normalizeText(existing.text) === norm) {
          existing.start = Math.min(existing.start, rawCue.start);
          existing.end = Math.max(existing.end, rawCue.end);
          isOverlapDup = true;
          break;
        }
      }
      if (isOverlapDup) continue;

      tr.cueKeys.add(dedupeKey);
      tr.cues.push({ start: rawCue.start, end: rawCue.end, text });
      added++;
    }

    if (added > 0) {
      tr.cues.sort((a, b) => a.start - b.start);
      tr.updatedAt = Date.now();
    }

    // Auto-select the first substantial track, or a newer track if user hasn't picked one
    // and current track has zero DOM matches.
    if (!selectedTrackKey) {
      selectedTrackKey = key;
    } else if (!manualTrackSelected && key !== selectedTrackKey) {
      const cur = capturedTracks.get(selectedTrackKey);
      if (cur && cur.domHits === 0 && tr.cues.length >= 20 && tr.cues.length > cur.cues.length) {
        selectedTrackKey = key;
      }
    }

    ensureOverlayLoop();
  }

  function applyOffsetToAll(forceZeroPass = false) {
    const videos = getAllVideos();
    let captionTracks = 0;
    let activeTracks = 0;
    let totalCues = 0;

    for (let i = 0; i < videos.length; i++) {
      const video = videos[i];
      bindVideoEvents(video);
      const tracks = video.textTracks;
      if (!tracks) continue;

      for (let j = 0; j < tracks.length; j++) {
        const track = tracks[j];
        if (!isCaptionTrack(track)) continue;
        captionTracks++;
        bindTrackEvents(track);

        if (track.mode !== 'disabled') {
          activeTracks++;
          totalCues += applyOffsetToTrack(track, forceZeroPass);
        }
      }
    }

    const useCaptured = totalCues === 0 && capturedTracks.size > 0;
    const capTrack = useCaptured ? getSelectedCapturedTrack() : null;
    updateCapturedOverlayAndHiding();

    return {
      videos: videos.length,
      captionTracks,
      activeTracks,
      totalCues,
      sourceMode: useCaptured ? 'captured' : totalCues > 0 ? 'native' : 'none',
      capturedTrackCount: capturedTracks.size,
      capturedCueCount: capTrack ? capTrack.cues.length : 0,
      capturedFormat: capTrack ? capTrack.format : null,
      offsetMs,
    };
  }

  function ensureResyncLoop() {
    if (isTransformActive() && resyncTimer === null) {
      resyncTimer = setInterval(() => {
        if (!isTransformActive()) {
          clearInterval(resyncTimer);
          resyncTimer = null;
          return;
        }
        applyOffsetToAll(false);
      }, RESYNC_INTERVAL_MS);
    } else if (!isTransformActive() && resyncTimer !== null) {
      clearInterval(resyncTimer);
      resyncTimer = null;
    }
  }

  function showToast(text, isWarning = false) {
    const host = getToastHost();
    if (!host) return;

    let el = document.getElementById(TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = TOAST_ID;
      Object.assign(el.style, {
        position: 'fixed',
        top: '20px',
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: '2147483647',
        padding: '8px 14px',
        borderRadius: '8px',
        fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
        fontSize: '14px',
        fontWeight: '600',
        letterSpacing: '0.01em',
        color: '#f8fafc',
        background: 'rgba(15, 23, 42, 0.90)',
        border: '1px solid rgba(148, 163, 184, 0.35)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.45)',
        pointerEvents: 'none',
        transition: 'opacity 140ms ease',
        opacity: '0',
        backdropFilter: 'blur(6px)',
      });
    }

    if (el.parentNode !== host) {
      host.appendChild(el);
    }

    el.textContent = text;
    el.style.borderColor = isWarning
      ? 'rgba(251, 191, 36, 0.6)'
      : 'rgba(56, 189, 248, 0.6)';
    el.style.opacity = '1';

    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (el) el.style.opacity = '0';
    }, 1500);
  }

  function setOffset(newOffsetMs, shouldToast = true, customToast = null, resetAll = false) {
    const wasActive = isTransformActive();
    offsetMs = Math.round(newOffsetMs);
    if (resetAll) {
      subRate = 1;
      syncPointA = null;
    }
    const forceZeroPass = !isTransformActive() && wasActive;
    const stats = applyOffsetToAll(forceZeroPass);
    ensureOverlayLoop();
    ensureResyncLoop();

    if (customToast) {
      showToast(customToast, false);
    } else if (shouldToast && stats.videos > 0) {
      const rateSuffix =
        Math.abs(subRate - 1) >= 1e-4 ? ` • ${subRate.toFixed(3)}×` : '';
      if (stats.sourceMode === 'captured') {
        const direction =
          offsetMs > 0 ? 'later' : offsetMs < 0 ? 'earlier' : 'original';
        showToast(`Subtitles: ${formatOffset(offsetMs)} (${direction}, overlay)${rateSuffix}`);
      } else if (stats.captionTracks === 0) {
        showToast(
          `Subtitles: ${formatOffset(offsetMs)} (no tracks detected — refresh?)`,
          true
        );
      } else if (stats.activeTracks === 0) {
        showToast(
          `Subtitles: ${formatOffset(offsetMs)} (turn captions on)`,
          true
        );
      } else {
        const direction =
          offsetMs > 0 ? 'later' : offsetMs < 0 ? 'earlier' : 'synced';
        showToast(`Subtitles: ${formatOffset(offsetMs)} (${direction})${rateSuffix}`);
      }
    }

    return stats;
  }

  function setRatePivoted(newRateRaw) {
    const newRate = Math.max(0.8, Math.min(1.25, Number(newRateRaw) || 1));
    const video = pickPrimaryVideo();
    const oldRate = subRate;
    const oldShiftSec = offsetMs / 1000;
    let newOffsetMs = offsetMs;
    if (video && Number.isFinite(video.currentTime)) {
      const t = video.currentTime;
      // Keep the subtitle at the current playback time locked while changing slope.
      const origNow = (t - oldShiftSec) / oldRate;
      newOffsetMs = Math.round((t - newRate * origNow) * 1000);
    }
    subRate = newRate;
    return setOffset(
      newOffsetMs,
      true,
      `Speed: ${newRate.toFixed(3)}× (offset ${formatOffset(newOffsetMs)})`
    );
  }

  function markSyncPoint() {
    const video = pickPrimaryVideo();
    if (!video || !Number.isFinite(video.currentTime)) return getStats();
    const t = video.currentTime;
    const orig = (t - offsetMs / 1000) / subRate;

    if (!syncPointA) {
      syncPointA = { t, orig };
      showToast(`Mark A saved at ${formatClock(t)} — adjust later & click Mark B`);
      return getStats();
    }

    const dOrig = orig - syncPointA.orig;
    const dT = t - syncPointA.t;
    if (Math.abs(dOrig) < 15 || Math.abs(dT) < 15) {
      showToast('Wait at least 15 s after Mark A before marking B', true);
      return getStats();
    }

    const solvedRate = dT / dOrig;
    if (!Number.isFinite(solvedRate) || solvedRate < 0.8 || solvedRate > 1.25) {
      syncPointA = null;
      showToast(`Invalid drift ratio (${solvedRate.toFixed(3)}×) — cleared Mark A`, true);
      return getStats();
    }

    const solvedOffsetMs = Math.round((syncPointA.t - solvedRate * syncPointA.orig) * 1000);
    subRate = solvedRate;
    syncPointA = null;
    setOffset(
      solvedOffsetMs,
      true,
      `Drift locked: ${solvedRate.toFixed(4)}× (offset ${formatOffset(solvedOffsetMs)})`
    );
    return getStats();
  }

  function pickPrimaryVideoAndTimeline() {
    checkSpaNavigation();
    const videos = getAllVideos();
    let bestVideo = null;
    let bestCues = [];
    let totalCaptionTracks = 0;

    // 1. Check native HTML5 textTracks first.
    for (let i = 0; i < videos.length; i++) {
      const video = videos[i];
      const tracks = video.textTracks;
      if (!tracks) continue;

      let allCues = [];
      let speechCues = [];
      let videoCaptionTracks = 0;

      for (let j = 0; j < tracks.length; j++) {
        const track = tracks[j];
        if (!isCaptionTrack(track)) continue;
        videoCaptionTracks++;
        totalCaptionTracks++;
        if (track.mode === 'disabled' || !track.cues) continue;

        const cues = Array.from(track.cues);
        for (let k = 0; k < cues.length; k++) {
          const cue = cues[k];
          const orig = getOrigTimes(cue);
          if (orig.end > orig.start) {
            allCues.push([orig.start, orig.end]);
            if (!isPureNonSpeechText(cue.text)) {
              speechCues.push([orig.start, orig.end]);
            }
          }
        }
      }

      const videoCues =
        speechCues.length >= Math.max(5, allCues.length * 0.2)
          ? speechCues
          : allCues;

      if (
        !bestVideo ||
        (videoCues.length > 0 && bestCues.length === 0) ||
        (videoCues.length > 0 && !video.paused && bestVideo.paused) ||
        (videoCues.length > bestCues.length && video.paused === bestVideo.paused) ||
        (bestCues.length === 0 && videoCaptionTracks > 0)
      ) {
        bestVideo = video;
        bestCues = videoCues;
      }
    }

    // 2. Fallback to intercepted custom JS subtitle track.
    if (bestCues.length === 0 && capturedTracks.size > 0) {
      const cap = getSelectedCapturedTrack();
      const video = pickPrimaryVideo();
      if (cap && cap.cues.length > 0 && video) {
        const allCues = [];
        const speechCues = [];
        for (let i = 0; i < cap.cues.length; i++) {
          const c = cap.cues[i];
          if (c.end > c.start) {
            allCues.push([c.start, c.end]);
            if (!isPureNonSpeechText(c.text)) {
              speechCues.push([c.start, c.end]);
            }
          }
        }
        bestVideo = video;
        bestCues =
          speechCues.length >= Math.max(5, allCues.length * 0.2)
            ? speechCues
            : allCues;
        totalCaptionTracks += capturedTracks.size;
      }
    }

    return {
      video: bestVideo,
      cues: bestCues,
      captionTracks: totalCaptionTracks,
      videoCount: videos.length,
    };
  }

  function stopTicks() {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    tickSessionId = null;
    lastExportedCueCount = 0;
  }

  function startTicks(sessionId) {
    stopTicks();
    tickSessionId = sessionId;

    tickTimer = setInterval(() => {
      if (tickSessionId !== sessionId) {
        stopTicks();
        return;
      }
      const info = pickPrimaryVideoAndTimeline();
      if (!info.video) return;

      const payload = {
        target: 'background',
        type: 'SUBSYNC_TICK',
        sessionId,
        currentTime: info.video.currentTime || 0,
        paused: Boolean(
          info.video.paused || info.video.ended || info.video.readyState < 2
        ),
        playbackRate: info.video.playbackRate || 1,
      };

      if (info.cues.length !== lastExportedCueCount && info.cues.length > 0) {
        lastExportedCueCount = info.cues.length;
        payload.cues = info.cues;
      }

      try {
        chrome.runtime.sendMessage(payload, () => {
          void chrome.runtime.lastError;
        });
      } catch (_) {
        stopTicks();
      }
    }, TICK_INTERVAL_MS);
  }

  function notifyManualOverride() {
    if (!tickSessionId) return;
    try {
      chrome.runtime.sendMessage(
        {
          target: 'background',
          type: 'SUBSYNC_MANUAL_OVERRIDE',
          sessionId: tickSessionId,
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch (_) {}
  }

  function getStats() {
    checkSpaNavigation();
    const videos = getAllVideos();
    const native = countNativeStats(videos);
    const useCaptured = native.totalCues === 0 && capturedTracks.size > 0;
    const capTrack = useCaptured ? getSelectedCapturedTrack() : null;

    const capturedList = Array.from(capturedTracks.values()).map((tr) => ({
      key: tr.key,
      label: tr.label,
      format: tr.format,
      cueCount: tr.cues.length,
    }));

    return {
      videos: videos.length,
      captionTracks: native.captionTracks,
      activeTracks: native.activeTracks,
      totalCues: native.totalCues,
      sourceMode: useCaptured ? 'captured' : native.totalCues > 0 ? 'native' : 'none',
      capturedTracks: capturedList,
      selectedTrackKey: capTrack ? capTrack.key : null,
      capturedCueCount: capTrack ? capTrack.cues.length : 0,
      capturedFormat: capTrack ? capTrack.format : null,
      hideSiteCaptions,
      forceOverlayMode,
      overlayActive: useCaptured || (native.totalCues > 0 && forceOverlayMode),
      bottomPct:
        customBottomPct !== null
          ? customBottomPct
          : capturedStyle
            ? Math.round(capturedStyle.bottomRatio * 100)
            : 12,
      offsetMs,
      subRate,
      markATime: syncPointA ? formatClock(syncPointA.t) : null,
      isTopFrame: window === window.top,
    };
  }

  function sendStatus(requestId, stats) {
    if (!requestId) return;
    try {
      chrome.runtime.sendMessage(
        {
          type: 'SUBSYNC_STATUS',
          requestId,
          stats,
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch (_) {}
  }

  // Receive intercepted custom JS subtitle files from MAIN-world injector.js
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__sts !== 'SUB_DATA') return;
    handleInterceptedSubtitles(e.data);
  });

  // Handshake so injector.js replays any subtitle files fetched before document_idle.
  try {
    window.postMessage({ __sts: 'READY' }, '*');
  } catch (_) {}

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.ctrlKey || e.metaKey) return;
      if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) {
        return;
      }

      const code = e.code;
      if (
        code !== 'BracketLeft' &&
        code !== 'BracketRight' &&
        code !== 'Backslash'
      ) {
        return;
      }
      if (code === 'Backslash' && e.repeat) return;

      if (getAllVideos().length === 0) return;

      const step = e.shiftKey
        ? COARSE_STEP_MS
        : e.altKey
          ? FINE_STEP_MS
          : NORMAL_STEP_MS;

      if (code === 'BracketLeft') {
        e.preventDefault();
        e.stopPropagation();
        notifyManualOverride();
        setOffset(offsetMs - step, true);
      } else if (code === 'BracketRight') {
        e.preventDefault();
        e.stopPropagation();
        notifyManualOverride();
        setOffset(offsetMs + step, true);
      } else if (code === 'Backslash') {
        e.preventDefault();
        e.stopPropagation();
        notifyManualOverride();
        setOffset(0, true, null, true);
      }
    },
    true
  );

  document.addEventListener('fullscreenchange', () => {
    const toast = document.getElementById(TOAST_ID);
    const host = getToastHost();
    if (toast && host && toast.parentNode !== host) {
      host.appendChild(toast);
    }
    const overlay = document.getElementById(OVERLAY_ID);
    if (overlay && host && overlay.parentNode !== host) {
      host.appendChild(overlay);
    }
    updateCapturedOverlayAndHiding();
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'SUBSYNC_PING') {
      sendStatus(msg.requestId, getStats());
    } else if (msg.type === 'SUBSYNC_SET_OFFSET') {
      if (getAllVideos().length === 0) return;
      if (typeof msg.subRate === 'number' && Number.isFinite(msg.subRate)) {
        subRate = Math.max(0.8, Math.min(1.25, msg.subRate));
      }
      const stats = setOffset(
        Number(msg.offsetMs) || 0,
        !msg.suppressToast,
        msg.toastText || null,
        Boolean(msg.resetAll)
      );
      if (msg.requestId) {
        sendStatus(msg.requestId, {
          ...getStats(),
          ...stats,
          isTopFrame: window === window.top,
        });
      }
    } else if (msg.type === 'SUBSYNC_SET_RATE') {
      if (getAllVideos().length === 0) return;
      const stats = setRatePivoted(msg.rate);
      sendStatus(msg.requestId, { ...getStats(), ...stats, isTopFrame: window === window.top });
    } else if (msg.type === 'SUBSYNC_MARK_SYNC') {
      if (getAllVideos().length === 0) return;
      sendStatus(msg.requestId, markSyncPoint());
    } else if (msg.type === 'SUBSYNC_SELECT_TRACK') {
      if (msg.trackKey && capturedTracks.has(msg.trackKey)) {
        selectedTrackKey = msg.trackKey;
        manualTrackSelected = true;
        capturedStyle = null;
        verifiedCaptionEls.clear();
        restoreAllHiddenElements();
        updateCapturedOverlayAndHiding();
        sendStatus(msg.requestId, getStats());
      }
    } else if (msg.type === 'SUBSYNC_SET_FORCE_OVERLAY') {
      forceOverlayMode = Boolean(msg.enabled);
      if (!forceOverlayMode) {
        removeOverlay();
        restoreAllHiddenElements();
      }
      ensureOverlayLoop();
      updateCapturedOverlayAndHiding();
      sendStatus(msg.requestId, getStats());
    } else if (msg.type === 'SUBSYNC_SET_HIDE_SITE') {
      hideSiteCaptions = Boolean(msg.hide);
      ensureOverlayLoop();
      if (!hideSiteCaptions) {
        restoreAllHiddenElements();
      } else {
        updateCapturedOverlayAndHiding();
      }
      sendStatus(msg.requestId, getStats());
    } else if (msg.type === 'SUBSYNC_SET_BOTTOM_PCT') {
      const val = Number(msg.bottomPct);
      if (Number.isFinite(val)) {
        customBottomPct = Math.max(4, Math.min(35, val));
        updateCapturedOverlayAndHiding();
      }
      sendStatus(msg.requestId, getStats());
    } else if (msg.type === 'SUBSYNC_GET_TIMELINE') {
      const info = pickPrimaryVideoAndTimeline();
      if (info.videoCount === 0) return;
      lastExportedCueCount = info.cues.length;
      try {
        chrome.runtime.sendMessage(
          {
            target: 'background',
            type: 'SUBSYNC_TIMELINE',
            sessionId: msg.sessionId,
            cues: info.cues,
            captionTracks: info.captionTracks,
            currentTime: info.video ? info.video.currentTime || 0 : 0,
            paused: info.video
              ? Boolean(info.video.paused || info.video.ended)
              : true,
            playbackRate: info.video ? info.video.playbackRate || 1 : 1,
            currentOffsetMs: offsetMs,
          },
          () => {
            void chrome.runtime.lastError;
          }
        );
      } catch (_) {}
    } else if (msg.type === 'SUBSYNC_START_TICKS') {
      startTicks(msg.sessionId);
    } else if (msg.type === 'SUBSYNC_STOP_TICKS') {
      stopTicks();
    } else if (msg.type === 'SUBSYNC_TOAST') {
      if (getAllVideos().length === 0 && window !== window.top) return;
      showToast(msg.text, Boolean(msg.isWarning));
    }
  });
})();
