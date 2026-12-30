(() => {
  'use strict';

  if (window.__subtitleTimingShiftLoaded) return;
  window.__subtitleTimingShiftLoaded = true;

  const FINE_STEP_MS = 50;
  const NORMAL_STEP_MS = 200;
  const COARSE_STEP_MS = 1000;
  const TOAST_ID = '__sts_toast__';
  const RESYNC_INTERVAL_MS = 600;
  const TICK_INTERVAL_MS = 100;
  const CAPTION_KINDS = new Set(['', 'subtitles', 'captions']);

  let offsetMs = 0;
  let toastTimer = null;
  let resyncTimer = null;
  let tickTimer = null;
  let tickSessionId = null;
  let lastExportedCueCount = 0;
  const originalCues = new WeakMap(); // TextTrackCue -> { start, end }
  const boundTracks = new WeakSet();
  const boundVideos = new WeakSet();

  function formatOffset(ms) {
    const sign = ms > 0 ? '+' : '';
    if (ms === 0) return '0.00 s';
    return `${sign}${(ms / 1000).toFixed(2)} s`;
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

  function getAllVideos() {
    return collectVideos(document, []);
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
      // Update in safe order so startTime never temporarily exceeds endTime.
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

    if (offsetMs === 0 && !forceZeroPass) return cueList.length;

    // Snapshot first: mutating cue.startTime re-sorts TextTrackCueList live.
    const cues = Array.from(cueList);
    const shiftSec = offsetMs / 1000;

    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      const orig = getOrigTimes(cue);
      const rawStart = orig.start + shiftSec;
      const rawEnd = orig.end + shiftSec;

      if (rawEnd <= 0) {
        shiftCueSafely(cue, 0, 0);
      } else {
        shiftCueSafely(cue, rawStart, rawEnd);
      }
    }

    return cues.length;
  }

  function bindTrackEvents(track) {
    if (!track || boundTracks.has(track)) return;
    boundTracks.add(track);
    track.addEventListener('cuechange', () => {
      if (offsetMs !== 0) {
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
          if (offsetMs !== 0) applyOffsetToTrack(e.track);
        }
      });
      tracks.addEventListener('change', () => {
        if (offsetMs !== 0) applyOffsetToAll(false);
      });
    }

    video.addEventListener('loadedmetadata', () => {
      if (offsetMs !== 0) applyOffsetToAll(false);
    });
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

    return {
      videos: videos.length,
      captionTracks,
      activeTracks,
      totalCues,
      offsetMs,
    };
  }

  function ensureResyncLoop() {
    if (offsetMs !== 0 && resyncTimer === null) {
      resyncTimer = setInterval(() => {
        if (offsetMs === 0) {
          clearInterval(resyncTimer);
          resyncTimer = null;
          return;
        }
        applyOffsetToAll(false);
      }, RESYNC_INTERVAL_MS);
    } else if (offsetMs === 0 && resyncTimer !== null) {
      clearInterval(resyncTimer);
      resyncTimer = null;
    }
  }

  function getToastHost() {
    return (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.documentElement
    );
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

  function setOffset(newOffsetMs, shouldToast = true, customToast = null) {
    const prev = offsetMs;
    offsetMs = Math.round(newOffsetMs);
    const forceZeroPass = offsetMs === 0 && prev !== 0;
    const stats = applyOffsetToAll(forceZeroPass);
    ensureResyncLoop();

    if (customToast) {
      showToast(customToast, false);
    } else if (shouldToast && stats.videos > 0) {
      if (stats.captionTracks === 0) {
        showToast(
          `Subtitles: ${formatOffset(offsetMs)} (no native tracks here)`,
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
        showToast(`Subtitles: ${formatOffset(offsetMs)} (${direction})`);
      }
    }

    return stats;
  }

  function isPureNonSpeechCue(cue) {
    const raw = typeof cue.text === 'string' ? cue.text : '';
    if (!raw) return false;
    const stripped = raw
      .replace(/<[^>]*>/g, '')
      .replace(/\{[^}]*\}/g, '')
      .trim();
    if (!stripped) return true;
    // Skip SDH music/sound-effect descriptors like "[music playing]", "(sighs)", "♪ ... ♪".
    if (/^[♪♫\s]+$/.test(stripped)) return true;
    if (/^[♪♫][\s\S]*[♪♫]$/.test(stripped)) return true;
    if (/^(\[[^\]]*\]|\([^)]*\)|[♪♫\-–—\s])+$/.test(stripped)) return true;
    return false;
  }

  function pickPrimaryVideoAndTimeline() {
    const videos = getAllVideos();
    let bestVideo = null;
    let bestCues = [];
    let totalCaptionTracks = 0;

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
            if (!isPureNonSpeechCue(cue)) {
              speechCues.push([orig.start, orig.end]);
            }
          }
        }
      }

      // Use speech-only cues when plenty exist; otherwise fall back to all cues.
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
        paused: Boolean(info.video.paused || info.video.ended || info.video.readyState < 2),
        playbackRate: info.video.playbackRate || 1,
      };

      // Send updated cues if HLS/DASH buffered more subtitle segments.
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
    const videos = getAllVideos();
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

    return {
      videos: videos.length,
      captionTracks,
      activeTracks,
      totalCues,
      offsetMs,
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

  window.addEventListener(
    'keydown',
    (e) => {
      if (e.ctrlKey || e.metaKey || e.repeat) return;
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
        setOffset(0, true);
      }
    },
    true
  );

  document.addEventListener('fullscreenchange', () => {
    const el = document.getElementById(TOAST_ID);
    const host = getToastHost();
    if (el && host && el.parentNode !== host) {
      host.appendChild(el);
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'SUBSYNC_PING') {
      sendStatus(msg.requestId, getStats());
    } else if (msg.type === 'SUBSYNC_SET_OFFSET') {
      if (getAllVideos().length === 0) return;
      const stats = setOffset(
        Number(msg.offsetMs) || 0,
        !msg.suppressToast,
        msg.toastText || null
      );
      if (msg.requestId) {
        sendStatus(msg.requestId, {
          ...stats,
          isTopFrame: window === window.top,
        });
      }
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
            paused: info.video ? Boolean(info.video.paused || info.video.ended) : true,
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
