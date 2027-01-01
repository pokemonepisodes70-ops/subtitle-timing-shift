importScripts('correlator.js');

(() => {
  'use strict';

  const OFFSCREEN_PATH = 'offscreen.html';
  const MAX_SAMPLES = 1200; // keep rolling history up to 120 s
  const MAX_ELAPSED_MS = 110000;
  const TIMEOUT_SAMPLES = 650; // stop cleanly after 65 s of playing audio if unverified
  const EVAL_INTERVAL_MS = 750;
  const TIMELINE_COLLECT_MS = 200;

  let session = null;

  function formatOffset(ms) {
    const sign = ms > 0 ? '+' : '';
    if (ms === 0) return '0.00 s';
    return `${sign}${(ms / 1000).toFixed(2)} s`;
  }

  function publicState() {
    if (!session) {
      return { active: false, state: 'idle' };
    }
    return {
      active:
        session.state === 'collecting_timeline' ||
        session.state === 'listening',
      tabId: session.tabId,
      state: session.state,
      message: session.message,
      sampleCount: session.samples.length,
      bestOffsetMs: session.bestOffsetMs,
      appliedOffsetMs: session.appliedOffsetMs,
      bestR: session.bestR,
      margin: session.margin,
      zScore: session.zScore,
      minHalfR: session.minHalfR,
      dynDb: session.dynDb,
      maxDbSeen: session.maxDbSeen,
      nearEdge: session.nearEdge,
      maxOffsetSec: session.maxOffsetSec,
      elapsedSec: Math.round((Date.now() - session.startedAt) / 1000),
      suggestedOffsetMs:
        session.state === 'error' ? session.bestOffsetMs : null,
    };
  }

  function notifyPopup() {
    try {
      chrome.runtime.sendMessage(
        {
          target: 'popup',
          type: 'AUTOSYNC_STATE',
          data: publicState(),
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch (_) {}
  }

  function sendToFrame(tabId, frameId, payload) {
    try {
      if (typeof frameId === 'number') {
        chrome.tabs.sendMessage(tabId, payload, { frameId }, () => {
          void chrome.runtime.lastError;
        });
      } else {
        chrome.tabs.sendMessage(tabId, payload, () => {
          void chrome.runtime.lastError;
        });
      }
    } catch (_) {}
  }

  async function ensureOffscreenDocument() {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
    });
    if (existing && existing.length > 0) return;

    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
      justification:
        'Analyzes tab audio locally to auto-sync HTML5 subtitles and routes audio back to speakers.',
    });
  }

  async function closeOffscreenDocument() {
    try {
      chrome.runtime.sendMessage(
        {
          target: 'offscreen',
          type: 'OFFSCREEN_STOP',
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch (_) {}

    try {
      const existing = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
      });
      if (existing && existing.length > 0) {
        await chrome.offscreen.closeDocument();
      }
    } catch (_) {}
  }

  function finishSession(finalState, message, toastText = null, toastWarn = false) {
    if (!session) return;
    const { tabId, targetFrameId, timelineTimer } = session;
    if (timelineTimer) clearTimeout(timelineTimer);

    if (tabId !== null) {
      sendToFrame(tabId, targetFrameId, {
        type: 'SUBSYNC_STOP_TICKS',
      });
      if (toastText) {
        sendToFrame(tabId, targetFrameId, {
          type: 'SUBSYNC_TOAST',
          text: toastText,
          isWarning: toastWarn,
        });
      }
    }

    session.state = finalState;
    session.message = message;
    const snapshot = publicState();
    session = null;

    closeOffscreenDocument();

    try {
      chrome.runtime.sendMessage(
        {
          target: 'popup',
          type: 'AUTOSYNC_STATE',
          data: snapshot,
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch (_) {}
  }

  function startSession(tabId, streamId, maxOffsetSec = 30) {
    if (session) {
      finishSession('stopped', 'Auto-Sync restarted.');
    }

    const sessionId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    session = {
      id: sessionId,
      tabId,
      streamId,
      maxOffsetSec: Math.max(10, Math.min(60, Number(maxOffsetSec) || 30)),
      state: 'collecting_timeline',
      message: 'Checking video captions...',
      targetFrameId: null,
      candidates: [],
      cues: [],
      lastMediaTime: 0,
      lastTickAt: 0,
      paused: false,
      playbackRate: 1,
      samples: [],
      maxDbSeen: -120,
      dynDb: 0,
      nearEdge: false,
      silentTicks: 0,
      lastEvalAt: 0,
      bestOffsetMs: null,
      appliedOffsetMs: null,
      bestR: 0,
      margin: 0,
      zScore: 0,
      minHalfR: 0,
      startedAt: Date.now(),
      timelineTimer: null,
    };

    notifyPopup();

    sendToFrame(tabId, undefined, {
      type: 'SUBSYNC_GET_TIMELINE',
      sessionId,
    });

    session.timelineTimer = setTimeout(() => {
      if (!session || session.id !== sessionId) return;
      onTimelineCollectionDone(sessionId);
    }, TIMELINE_COLLECT_MS);
  }

  async function onTimelineCollectionDone(sessionId) {
    if (!session || session.id !== sessionId) return;

    const withCues = session.candidates.filter((c) => c.cues.length > 0);
    if (withCues.length === 0) {
      const sawAnyVideo = session.candidates.length > 0;
      const sawTracksOff = session.candidates.some((c) => c.captionTracks > 0);
      const msg = !sawAnyVideo
        ? 'No video detected on this tab. Refresh the page if you just updated the extension.'
        : sawTracksOff
          ? 'Turn captions ON in the player first, then click Auto-Sync.'
          : 'No native HTML5 caption tracks found. Auto-Sync needs exposed textTracks.';
      finishSession('error', msg, `Auto-Sync: ${msg}`, true);
      return;
    }

    withCues.sort((a, b) => {
      if (a.paused !== b.paused) return a.paused ? 1 : -1;
      return b.cues.length - a.cues.length;
    });

    const chosen = withCues[0];
    session.targetFrameId = chosen.frameId;
    session.cues = chosen.cues;
    session.lastMediaTime = chosen.currentTime;
    session.lastTickAt = Date.now();
    session.paused = chosen.paused;
    session.playbackRate = chosen.playbackRate || 1;
    session.appliedOffsetMs = chosen.currentOffsetMs || 0;
    session.state = 'listening';
    session.message = chosen.paused
      ? 'Press play — waiting for audio...'
      : `Listening... keep playing (~25–60 s of dialogue needed; ${chosen.cues.length} speech cues)`;
    notifyPopup();

    sendToFrame(session.tabId, session.targetFrameId, {
      type: 'SUBSYNC_START_TICKS',
      sessionId,
    });

    sendToFrame(session.tabId, session.targetFrameId, {
      type: 'SUBSYNC_TOAST',
      text: 'Auto-Sync listening (~30–60 s of dialogue)...',
      isWarning: false,
    });

    try {
      await ensureOffscreenDocument();
      if (!session || session.id !== sessionId) return;
      chrome.runtime.sendMessage(
        {
          target: 'offscreen',
          type: 'OFFSCREEN_START',
          sessionId,
          streamId: session.streamId,
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch (err) {
      finishSession(
        'error',
        `Could not start audio capture: ${err && err.message ? err.message : err}`,
        'Auto-Sync failed to start audio capture',
        true
      );
    }
  }

  function applyOffsetSilentlyOrToast(offsetMs, toastText, subRate = 1) {
    if (!session) return;
    session.appliedOffsetMs = offsetMs;
    sendToFrame(session.tabId, session.targetFrameId, {
      type: 'SUBSYNC_SET_OFFSET',
      offsetMs,
      subRate,
      suppressToast: !toastText,
      toastText,
    });
  }

  function evaluateSession() {
    if (!session || session.state !== 'listening') return;

    const elapsedMs = Date.now() - session.startedAt;
    const sampleSec = Math.round(session.samples.length / 10);

    const res = globalThis.SubSyncCorrelator.estimateOffsetWithRate(
      session.cues,
      session.samples,
      {
        maxOffsetSec: session.maxOffsetSec,
        minSamples: 100,
      }
    );

    if (typeof res.dynDb === 'number') {
      session.dynDb = res.dynDb;
    }

    if (res.ready) {
      const rate = typeof res.rate === 'number' ? res.rate : 1;
      const hasRateShift = Math.abs(rate - 1) >= 0.002;
      const rateTag = hasRateShift ? ` • ${rate.toFixed(3)}×` : '';

      session.bestOffsetMs = res.offsetMs;
      session.bestR = res.bestR;
      session.margin = res.margin;
      session.zScore = res.zScore;
      session.minHalfR = res.minHalfR;
      session.nearEdge = Boolean(res.nearEdge);

      const confPct = Math.round(Math.max(0, Math.min(1, res.bestR)) * 100);
      const zText = Number.isFinite(res.zScore) ? res.zScore.toFixed(1) : '0.0';
      const h1 = Math.round(res.half1R * 100);
      const h2 = Math.round(res.half2R * 100);
      const peakDb = Math.round(session.maxDbSeen);

      if (res.confident) {
        const label = `Auto-synced: ${formatOffset(res.offsetMs)}${rateTag} (z=${zText}, match ${confPct}%, halves ${h1}/${h2}%)`;
        const toast = hasRateShift
          ? `Auto-synced: ${formatOffset(res.offsetMs)} • ${rate.toFixed(3)}× (FPS fixed!)`
          : `Auto-synced: ${formatOffset(res.offsetMs)}`;
        applyOffsetSilentlyOrToast(res.offsetMs, toast, rate);
        finishSession('locked', label, null);
        return;
      }

      // Never mutate subtitles until statistically verified!
      const edgeWarn = res.nearEdge ? ' • near edge!' : '';
      session.message = `Verifying (${sampleSec}s) • Lead: ${formatOffset(res.offsetMs)}${rateTag} | z=${zText}/4.0 | halves ${h1}/${h2}% | ${res.lineTransitions} lines | ${peakDb} dB${edgeWarn}`;
    } else if (res.reason === 'gathering_audio') {
      session.message = `Gathering speech (${sampleSec}s / ~25–60 s) • peak ${Math.round(session.maxDbSeen)} dB`;
    } else if (res.reason === 'low_variance' || res.reason === 'flat_activity') {
      session.message = `Listening (${sampleSec}s) • Audio ${Math.round(session.maxDbSeen)} dB, dyn ${Math.round(session.dynDb)} dB — need speech + pauses...`;
    } else {
      session.message = `Listening (${sampleSec}s) • Waiting for overlapping cues (peak ${Math.round(session.maxDbSeen)} dB)...`;
    }

    // Never force-apply a low-confidence guess on timeout!
    if (session.samples.length >= TIMEOUT_SAMPLES || elapsedMs >= MAX_ELAPSED_MS) {
      const bestInfo = res.ready
        ? ` Best unverified guess: ${formatOffset(res.offsetMs)} (z=${res.zScore.toFixed(1)}, match ${Math.round(res.bestR * 100)}%, halves ${Math.round(res.half1R * 100)}/${Math.round(res.half2R * 100)}%, ${res.lineTransitions} lines, peak ${Math.round(session.maxDbSeen)} dB).${res.nearEdge ? ' Try ±60 s range.' : ''}`
        : ` Audio peak ${Math.round(session.maxDbSeen)} dB, dyn ${Math.round(session.dynDb)} dB.`;
      finishSession(
        'error',
        `No verified lock — subtitles left unchanged.${bestInfo}`,
        'Auto-Sync could not verify — subtitles unchanged',
        true
      );
      return;
    }

    notifyPopup();
  }

  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || msg.target !== 'background') return;

    if (msg.type === 'AUTOSYNC_START') {
      if (typeof msg.tabId !== 'number' || !msg.streamId) return;
      startSession(msg.tabId, msg.streamId, msg.maxOffsetSec);
      return;
    }

    if (msg.type === 'AUTOSYNC_STOP') {
      if (session) {
        finishSession('stopped', 'Auto-Sync stopped.', 'Auto-Sync stopped', true);
      }
      return;
    }

    if (msg.type === 'AUTOSYNC_GET_STATE') {
      notifyPopup();
      return;
    }

    if (!session || msg.sessionId !== session.id) return;

    if (msg.type === 'SUBSYNC_TIMELINE') {
      session.candidates.push({
        frameId: sender && typeof sender.frameId === 'number' ? sender.frameId : 0,
        cues: Array.isArray(msg.cues) ? msg.cues : [],
        captionTracks: msg.captionTracks || 0,
        currentTime: Number(msg.currentTime) || 0,
        paused: Boolean(msg.paused),
        playbackRate: Number(msg.playbackRate) || 1,
        currentOffsetMs: Number(msg.currentOffsetMs) || 0,
      });
      return;
    }

    if (msg.type === 'SUBSYNC_TICK') {
      session.lastMediaTime = Number(msg.currentTime) || 0;
      session.lastTickAt = Date.now();
      session.paused = Boolean(msg.paused);
      session.playbackRate = Number(msg.playbackRate) || 1;
      if (Array.isArray(msg.cues) && msg.cues.length > 0) {
        session.cues = msg.cues;
      }
      return;
    }

    if (msg.type === 'SUBSYNC_MANUAL_OVERRIDE') {
      finishSession('stopped', 'Stopped Auto-Sync after manual adjustment.');
      return;
    }

    if (msg.type === 'OFFSCREEN_SAMPLE') {
      if (session.state !== 'listening') return;
      const now = Date.now();
      if (session.paused || now - session.lastTickAt > 900) {
        return;
      }

      const totalDb = Number.isFinite(msg.totalDb) ? msg.totalDb : -95;
      if (totalDb > session.maxDbSeen) session.maxDbSeen = totalDb;

      if (session.maxDbSeen < -80) {
        session.silentTicks++;
        if (session.silentTicks >= 25 && session.silentTicks % 15 === 0) {
          session.message = 'Waiting for audio — unmute tab or press play...';
          notifyPopup();
        }
        return;
      }
      session.silentTicks = 0;

      const dt = Math.min(0.25, Math.max(0, (now - session.lastTickAt) / 1000));
      const estT = session.lastMediaTime + dt * session.playbackRate;

      session.samples.push({
        t: estT,
        speechDb: Number.isFinite(msg.speechDb) ? msg.speechDb : -95,
        contrastDb: Number.isFinite(msg.contrastDb) ? msg.contrastDb : 0,
        harmonicity: Number.isFinite(msg.harmonicity) ? msg.harmonicity : 0,
      });
      if (session.samples.length > MAX_SAMPLES) {
        session.samples.shift();
      }

      if (now - session.lastEvalAt >= EVAL_INTERVAL_MS) {
        session.lastEvalAt = now;
        evaluateSession();
      }
      return;
    }

    if (msg.type === 'OFFSCREEN_ERROR') {
      finishSession(
        'error',
        `Audio capture failed: ${msg.error || 'unknown error'}`,
        'Auto-Sync audio capture failed',
        true
      );
    }
  });

  chrome.commands.onCommand.addListener((command, tab) => {
    if (command !== 'toggle-autosync') return;
    if (!tab || typeof tab.id !== 'number') return;

    if (session && session.tabId === tab.id) {
      finishSession('stopped', 'Auto-Sync stopped.', 'Auto-Sync stopped', true);
      return;
    }

    chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, (streamId) => {
      if (chrome.runtime.lastError || !streamId) {
        const reason =
          (chrome.runtime.lastError && chrome.runtime.lastError.message) ||
          'no stream id';
        sendToFrame(tab.id, undefined, {
          type: 'SUBSYNC_TOAST',
          text: `Auto-Sync shortcut error: ${reason}`,
          isWarning: true,
        });
        return;
      }
      startSession(tab.id, streamId, 30);
    });
  });

  chrome.tabs.onRemoved.addListener((tabId) => {
    if (session && session.tabId === tabId) {
      finishSession('stopped', 'Tab closed.');
    }
  });

  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (session && session.tabId === tabId && changeInfo.url) {
      finishSession('stopped', 'Page navigated.');
    }
  });
})();
