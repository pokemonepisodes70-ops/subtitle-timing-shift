(() => {
  'use strict';

  const offsetDisplay = document.getElementById('offsetDisplay');
  const statusBox = document.getElementById('statusBox');
  const autoSyncBtn = document.getElementById('autoSyncBtn');
  const autoSyncStatus = document.getElementById('autoSyncStatus');
  const applySuggestionBtn = document.getElementById('applySuggestionBtn');
  const rangeSelect = document.getElementById('rangeSelect');
  const capturedControls = document.getElementById('capturedControls');
  const trackSelect = document.getElementById('trackSelect');
  const forceOverlayRow = document.getElementById('forceOverlayRow');
  const forceOverlayToggle = document.getElementById('forceOverlayToggle');
  const hideSiteToggle = document.getElementById('hideSiteToggle');
  const posSlider = document.getElementById('posSlider');
  const posVal = document.getElementById('posVal');
  const rateButtons = Array.from(document.querySelectorAll('button[data-rate]'));
  const markSyncBtn = document.getElementById('markSyncBtn');
  const rateInfo = document.getElementById('rateInfo');
  const resetBtn = document.getElementById('resetBtn');
  const deltaButtons = Array.from(document.querySelectorAll('button[data-delta]'));

  let activeTabId = null;
  let currentOffsetMs = 0;
  let suggestedOffsetMs = null;
  let currentRequestId = null;
  let frameReports = [];
  let hasActiveCues = false;
  let autoSyncActive = false;

  function formatOffset(ms) {
    const sign = ms > 0 ? '+' : '';
    if (ms === 0) return '0.00 s';
    return `${sign}${(ms / 1000).toFixed(2)} s`;
  }

  function setManualEnabled(enabled) {
    resetBtn.disabled = !enabled;
    deltaButtons.forEach((btn) => {
      btn.disabled = !enabled;
    });
  }

  function updateAutoSyncButton() {
    if (autoSyncActive) {
      autoSyncBtn.disabled = false;
      autoSyncBtn.textContent = 'Stop Auto-Sync';
      autoSyncBtn.classList.add('running');
      rangeSelect.disabled = true;
    } else {
      autoSyncBtn.disabled = !hasActiveCues || activeTabId === null;
      autoSyncBtn.textContent = 'Auto-Sync';
      autoSyncBtn.classList.remove('running');
      rangeSelect.disabled = false;
    }
  }

  function renderAutoSyncState(data) {
    if (!data) return;
    if (
      data.tabId !== undefined &&
      activeTabId !== null &&
      data.tabId !== activeTabId
    ) {
      return;
    }

    autoSyncActive = Boolean(data.active);
    updateAutoSyncButton();

    if (data.state === 'idle') {
      autoSyncStatus.className = 'autosync-status hidden';
      applySuggestionBtn.classList.add('hidden');
      suggestedOffsetMs = null;
      return;
    }

    autoSyncStatus.classList.remove('hidden', 'done', 'err');
    applySuggestionBtn.classList.add('hidden');
    suggestedOffsetMs = null;

    if (data.state === 'locked') {
      autoSyncStatus.classList.add('done');
      if (typeof data.bestOffsetMs === 'number') {
        currentOffsetMs = data.bestOffsetMs;
        offsetDisplay.textContent = formatOffset(currentOffsetMs);
      }
    } else if (data.state === 'error' || data.state === 'stopped') {
      autoSyncStatus.classList.add('err');
      if (typeof data.appliedOffsetMs === 'number') {
        currentOffsetMs = data.appliedOffsetMs;
        offsetDisplay.textContent = formatOffset(currentOffsetMs);
      }
      if (data.state === 'error' && typeof data.suggestedOffsetMs === 'number') {
        suggestedOffsetMs = data.suggestedOffsetMs;
        applySuggestionBtn.textContent = `Try best guess: ${formatOffset(suggestedOffsetMs)}`;
        applySuggestionBtn.classList.remove('hidden');
      }
    } else if (typeof data.appliedOffsetMs === 'number') {
      currentOffsetMs = data.appliedOffsetMs;
      offsetDisplay.textContent = formatOffset(currentOffsetMs);
    }

    autoSyncStatus.textContent = data.message || '';
  }

  function renderReports() {
    let videos = 0;
    let captionTracks = 0;
    let activeTracks = 0;
    let totalCues = 0;
    let chosenOffset = null;
    let capturedReport = null;
    let activeReport = null;

    for (const r of frameReports) {
      videos += r.videos;
      captionTracks += r.captionTracks;
      activeTracks += r.activeTracks;
      totalCues += r.totalCues;
      if (r.activeTracks > 0 && r.totalCues > 0) {
        activeReport = r;
        chosenOffset = r.offsetMs;
      } else if (r.sourceMode === 'captured' && r.capturedCueCount > 0) {
        capturedReport = r;
        if (!activeReport) activeReport = r;
        if (chosenOffset === null) chosenOffset = r.offsetMs;
      } else if (chosenOffset === null && r.videos > 0) {
        chosenOffset = r.offsetMs;
      }
    }

    if (chosenOffset !== null) {
      currentOffsetMs = chosenOffset;
    }
    offsetDisplay.textContent = formatOffset(currentOffsetMs);

    const hasNativeCues = activeTracks > 0 && totalCues > 0;
    const hasCapturedCues = !hasNativeCues && capturedReport !== null;
    hasActiveCues = hasNativeCues || hasCapturedCues;
    updateAutoSyncButton();

    if (hasActiveCues && activeReport) {
      capturedControls.classList.remove('hidden');
      hideSiteToggle.checked = activeReport.hideSiteCaptions !== false;
      const pct = Math.round(
        typeof activeReport.bottomPct === 'number' ? activeReport.bottomPct : 12
      );
      posSlider.value = String(pct);
      posVal.textContent = `${pct}%`;

      const curRate = typeof activeReport.subRate === 'number' ? activeReport.subRate : 1;
      rateButtons.forEach((btn) => {
        const r = Number(btn.dataset.rate);
        btn.classList.toggle('active', Math.abs(r - curRate) < 0.002);
      });
      if (activeReport.markATime) {
        markSyncBtn.textContent = `Mark B (${activeReport.markATime})`;
        markSyncBtn.classList.add('pending');
      } else {
        markSyncBtn.textContent = 'Mark A';
        markSyncBtn.classList.remove('pending');
      }
      if (Math.abs(curRate - 1) >= 0.0005) {
        rateInfo.textContent = `Active drift speed: ${curRate.toFixed(4)}×`;
        rateInfo.classList.remove('hidden');
      } else {
        rateInfo.classList.add('hidden');
      }

      if (hasNativeCues) {
        forceOverlayRow.classList.remove('hidden');
        forceOverlayToggle.checked = Boolean(activeReport.forceOverlayMode);
      } else {
        forceOverlayRow.classList.add('hidden');
      }

      const tracks = hasCapturedCues ? capturedReport.capturedTracks || [] : [];
      trackSelect.innerHTML = '';
      if (tracks.length > 1) {
        trackSelect.classList.remove('hidden');
        for (const tr of tracks) {
          const opt = document.createElement('option');
          opt.value = tr.key;
          opt.textContent = `${tr.label} (${tr.format.toUpperCase()}, ${tr.cueCount} cues)`;
          if (tr.key === capturedReport.selectedTrackKey) opt.selected = true;
          trackSelect.appendChild(opt);
        }
      } else {
        trackSelect.classList.add('hidden');
      }
    } else {
      capturedControls.classList.add('hidden');
      trackSelect.classList.add('hidden');
      forceOverlayRow.classList.add('hidden');
    }

    if (videos === 0) {
      setManualEnabled(false);
      statusBox.className = 'status';
      statusBox.textContent =
        'No HTML5 video detected on this page (refresh the tab if you just installed or updated).';
      return;
    }

    setManualEnabled(true);

    if (hasNativeCues) {
      statusBox.className = 'status ok';
      const ovLabel = activeReport && activeReport.overlayActive ? ' + overlay' : '';
      statusBox.textContent = `Ready (native${ovLabel}): ${videos} video${videos === 1 ? '' : 's'}, ${activeTracks} active track${activeTracks === 1 ? '' : 's'} (${totalCues} cues).`;
    } else if (hasCapturedCues) {
      const fmt = (capturedReport.capturedFormat || 'sub').toUpperCase();
      statusBox.className = 'status ok';
      statusBox.textContent = `Ready (captured ${fmt}): ${capturedReport.capturedCueCount} cues intercepted from custom player.`;
    } else if (captionTracks > 0 && activeTracks === 0) {
      statusBox.className = 'status warn';
      statusBox.textContent = `Found ${captionTracks} caption track${captionTracks === 1 ? '' : 's'}, currently turned off. Enable captions in the player first.`;
    } else if (activeTracks > 0 && totalCues === 0) {
      statusBox.className = 'status warn';
      statusBox.textContent =
        'Caption track is on, waiting for cues to load. Press play first.';
    } else {
      statusBox.className = 'status warn';
      statusBox.textContent =
        'No native or intercepted subtitle file yet. Reload the page (with CC enabled) so the interceptor catches it, or switch subtitle language once.';
    }
  }

  function broadcast(type, payload = {}) {
    if (activeTabId === null) return;
    currentRequestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    frameReports = [];

    chrome.tabs.sendMessage(
      activeTabId,
      { type, requestId: currentRequestId, ...payload },
      () => {
        if (chrome.runtime.lastError && frameReports.length === 0) {
          setManualEnabled(false);
          hasActiveCues = false;
          updateAutoSyncButton();
          statusBox.className = 'status';
          statusBox.textContent =
            'Cannot run on this tab. Open a video page (or refresh it after updating).';
        }
      }
    );

    setTimeout(() => {
      if (frameReports.length === 0) {
        renderReports();
      }
    }, 250);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.target === 'popup' && msg.type === 'AUTOSYNC_STATE') {
      renderAutoSyncState(msg.data);
      return;
    }
    if (msg.type === 'SUBSYNC_STATUS' && msg.requestId === currentRequestId) {
      frameReports.push(msg.stats);
      renderReports();
    }
  });

  autoSyncBtn.addEventListener('click', () => {
    if (activeTabId === null) return;

    if (autoSyncActive) {
      chrome.runtime.sendMessage(
        {
          target: 'background',
          type: 'AUTOSYNC_STOP',
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
      return;
    }

    const maxOffsetSec = Number(rangeSelect.value) || 30;
    chrome.tabCapture.getMediaStreamId({ targetTabId: activeTabId }, (streamId) => {
      if (chrome.runtime.lastError || !streamId) {
        renderAutoSyncState({
          active: false,
          state: 'error',
          message:
            (chrome.runtime.lastError && chrome.runtime.lastError.message) ||
            'Could not access tab audio.',
        });
        return;
      }

      chrome.runtime.sendMessage(
        {
          target: 'background',
          type: 'AUTOSYNC_START',
          tabId: activeTabId,
          streamId,
          maxOffsetSec,
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    });
  });

  applySuggestionBtn.addEventListener('click', () => {
    if (suggestedOffsetMs === null) return;
    currentOffsetMs = suggestedOffsetMs;
    offsetDisplay.textContent = formatOffset(currentOffsetMs);
    applySuggestionBtn.classList.add('hidden');
    broadcast('SUBSYNC_SET_OFFSET', { offsetMs: currentOffsetMs });
  });

  trackSelect.addEventListener('change', () => {
    broadcast('SUBSYNC_SELECT_TRACK', { trackKey: trackSelect.value });
  });

  forceOverlayToggle.addEventListener('change', () => {
    broadcast('SUBSYNC_SET_FORCE_OVERLAY', { enabled: forceOverlayToggle.checked });
  });

  hideSiteToggle.addEventListener('change', () => {
    broadcast('SUBSYNC_SET_HIDE_SITE', { hide: hideSiteToggle.checked });
  });

  posSlider.addEventListener('input', () => {
    const pct = Number(posSlider.value) || 12;
    posVal.textContent = `${pct}%`;
    broadcast('SUBSYNC_SET_BOTTOM_PCT', { bottomPct: pct });
  });

  rateButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const rate = Number(btn.dataset.rate) || 1;
      broadcast('SUBSYNC_SET_RATE', { rate });
    });
  });

  markSyncBtn.addEventListener('click', () => {
    broadcast('SUBSYNC_MARK_SYNC');
  });

  deltaButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const delta = Number(btn.dataset.delta) || 0;
      if (autoSyncActive) {
        chrome.runtime.sendMessage(
          { target: 'background', type: 'AUTOSYNC_STOP' },
          () => {
            void chrome.runtime.lastError;
          }
        );
      }
      currentOffsetMs += delta;
      offsetDisplay.textContent = formatOffset(currentOffsetMs);
      broadcast('SUBSYNC_SET_OFFSET', { offsetMs: currentOffsetMs });
    });
  });

  resetBtn.addEventListener('click', () => {
    if (autoSyncActive) {
      chrome.runtime.sendMessage(
        { target: 'background', type: 'AUTOSYNC_STOP' },
        () => {
          void chrome.runtime.lastError;
        }
      );
    }
    currentOffsetMs = 0;
    offsetDisplay.textContent = formatOffset(0);
    broadcast('SUBSYNC_SET_OFFSET', { offsetMs: 0, resetAll: true });
  });

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs || tabs.length === 0 || tabs[0].id === undefined) {
      setManualEnabled(false);
      updateAutoSyncButton();
      statusBox.textContent = 'No active tab found.';
      return;
    }
    activeTabId = tabs[0].id;
    setManualEnabled(false);
    updateAutoSyncButton();
    broadcast('SUBSYNC_PING');
    chrome.runtime.sendMessage(
      {
        target: 'background',
        type: 'AUTOSYNC_GET_STATE',
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });
})();
