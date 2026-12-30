(() => {
  'use strict';

  const SAMPLE_INTERVAL_MS = 100;
  const FFT_SIZE = 2048;

  let activeSessionId = null;
  let mediaStream = null;
  let audioCtx = null;
  let sourceNode = null;
  let analyserNode = null;
  let sampleTimer = null;
  let freqBuffer = null;

  function binForFreq(freqHz, sampleRate, binCount) {
    const nyquist = sampleRate / 2;
    return Math.max(0, Math.min(binCount - 1, Math.round((freqHz / nyquist) * binCount)));
  }

  // Parseval-correct total band power + spectral flatness (lower = more harmonic/tonal).
  function bandStats(dbBins, startBin, endBin) {
    let sumPow = 0;
    let logSum = 0;
    let count = 0;
    for (let i = startBin; i <= endBin; i++) {
      const db = Number.isFinite(dbBins[i]) ? Math.max(-120, dbBins[i]) : -120;
      const p = Math.pow(10, db / 10);
      sumPow += p;
      logSum += Math.log(p + 1e-18);
      count++;
    }
    if (count === 0) {
      return { sumDb: -95, avgDb: -95, flatness: 1 };
    }
    const meanPow = sumPow / count;
    const geomMean = Math.exp(logSum / count);
    const flatness = meanPow > 0 ? Math.min(1, Math.max(0, geomMean / meanPow)) : 1;
    return {
      sumDb: Math.max(-95, 10 * Math.log10(sumPow + 1e-12)),
      avgDb: Math.max(-95, 10 * Math.log10(meanPow + 1e-12)),
      flatness,
    };
  }

  function stopCapture() {
    if (sampleTimer !== null) {
      clearInterval(sampleTimer);
      sampleTimer = null;
    }
    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch (_) {}
      sourceNode = null;
    }
    if (analyserNode) {
      try {
        analyserNode.disconnect();
      } catch (_) {}
      analyserNode = null;
    }
    if (mediaStream) {
      try {
        mediaStream.getTracks().forEach((track) => track.stop());
      } catch (_) {}
      mediaStream = null;
    }
    if (audioCtx) {
      try {
        audioCtx.close();
      } catch (_) {}
      audioCtx = null;
    }
    freqBuffer = null;
    activeSessionId = null;
  }

  async function startCapture(sessionId, streamId) {
    stopCapture();
    activeSessionId = sessionId;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: streamId,
          },
        },
        video: false,
      });

      if (activeSessionId !== sessionId) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      mediaStream = stream;

      const ctx = new AudioContext({ latencyHint: 'interactive' });
      audioCtx = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const source = ctx.createMediaStreamSource(stream);
      sourceNode = source;

      // CRITICAL: tabCapture mutes tab audio locally; pipe back to speakers.
      source.connect(ctx.destination);

      const analyser = ctx.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = 0.25;
      analyserNode = analyser;
      source.connect(analyser);

      freqBuffer = new Float32Array(analyser.frequencyBinCount);
      const sr = ctx.sampleRate;
      const binCount = analyser.frequencyBinCount;

      const lowStart = binForFreq(60, sr, binCount);
      const lowEnd = binForFreq(250, sr, binCount);
      const speechStart = binForFreq(300, sr, binCount);
      const speechEnd = binForFreq(3400, sr, binCount);
      const highStart = binForFreq(4200, sr, binCount);
      const highEnd = binForFreq(9500, sr, binCount);

      sampleTimer = setInterval(() => {
        if (activeSessionId !== sessionId || !analyserNode || !freqBuffer) return;

        analyserNode.getFloatFrequencyData(freqBuffer);

        const low = bandStats(freqBuffer, lowStart, lowEnd);
        const speech = bandStats(freqBuffer, speechStart, speechEnd);
        const high = bandStats(freqBuffer, highStart, highEnd);

        // Compare per-bin average density across bands so wider speech band isn't biased.
        const nonSpeechAvgDb = 0.6 * low.avgDb + 0.4 * high.avgDb;
        const contrastDb = speech.avgDb - nonSpeechAvgDb;
        const harmonicity = 1 - speech.flatness;

        const totalPow =
          Math.pow(10, low.sumDb / 10) +
          Math.pow(10, speech.sumDb / 10) +
          Math.pow(10, high.sumDb / 10);
        const totalDb = Math.max(-95, 10 * Math.log10(totalPow + 1e-12));

        try {
          chrome.runtime.sendMessage(
            {
              target: 'background',
              type: 'OFFSCREEN_SAMPLE',
              sessionId,
              speechDb: speech.sumDb,
              contrastDb,
              harmonicity,
              totalDb,
            },
            () => {
              void chrome.runtime.lastError;
            }
          );
        } catch (_) {}
      }, SAMPLE_INTERVAL_MS);

      chrome.runtime.sendMessage(
        {
          target: 'background',
          type: 'OFFSCREEN_READY',
          sessionId,
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    } catch (err) {
      stopCapture();
      try {
        chrome.runtime.sendMessage(
          {
            target: 'background',
            type: 'OFFSCREEN_ERROR',
            sessionId,
            error: err && err.message ? err.message : String(err),
          },
          () => {
            void chrome.runtime.lastError;
          }
        );
      } catch (_) {}
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || msg.target !== 'offscreen') return;
    if (msg.type === 'OFFSCREEN_START') {
      startCapture(msg.sessionId, msg.streamId);
    } else if (msg.type === 'OFFSCREEN_STOP') {
      stopCapture();
    }
  });
})();
