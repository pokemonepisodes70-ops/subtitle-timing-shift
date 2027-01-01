(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SubSyncCorrelator = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_STEP_SEC = 0.1;
  const DEFAULT_MAX_OFFSET_SEC = 30;
  const MIN_PEAK_SEPARATION_SEC = 3.0;
  const MAX_PEAK_HALF_WIDTH_SEC = 6.0;

  function mergeIntervals(rawIntervals) {
    if (!Array.isArray(rawIntervals) || rawIntervals.length === 0) return [];
    const sorted = rawIntervals
      .filter(
        (pair) =>
          Array.isArray(pair) &&
          pair.length >= 2 &&
          Number.isFinite(pair[0]) &&
          Number.isFinite(pair[1]) &&
          pair[1] > pair[0]
      )
      .map((pair) => [pair[0], pair[1]])
      .sort((a, b) => a[0] - b[0]);

    if (sorted.length === 0) return [];

    const merged = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const prev = merged[merged.length - 1];
      const curr = sorted[i];
      if (curr[0] <= prev[1]) {
        if (curr[1] > prev[1]) prev[1] = curr[1];
      } else {
        merged.push(curr);
      }
    }
    return merged;
  }

  function buildOnsetIntervals(merged, minGapSec = 0.25, preSec = 0.25, postSec = 0.35) {
    const onsets = [];
    for (let i = 0; i < merged.length; i++) {
      const [s] = merged[i];
      if (i > 0 && s - merged[i - 1][1] < minGapSec) continue;
      onsets.push([Math.max(0, s - preSec), s + postSec]);
    }
    return mergeIntervals(onsets);
  }

  function percentile(sorted, p) {
    if (sorted.length === 0) return 0;
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function normalizeSeries(arr, lowP, highP, minSpread) {
    const sorted = arr.slice().sort((a, b) => a - b);
    const floor = percentile(sorted, lowP);
    const ceil = percentile(sorted, highP);
    const spread = ceil - floor;
    const out = new Float32Array(arr.length);
    if (spread < minSpread) {
      return { values: out, spread, valid: false, floor, ceil };
    }
    for (let i = 0; i < arr.length; i++) {
      let v = (arr[i] - floor) / spread;
      if (v < 0) v = 0;
      else if (v > 1) v = 1;
      out[i] = v;
    }
    return { values: out, spread, valid: true, floor, ceil };
  }

  function sliceStats(arr, start, end) {
    const len = end - start;
    if (len <= 0) return { mean: 0, std: 0 };
    let sum = 0;
    for (let i = start; i < end; i++) sum += arr[i];
    const mean = sum / len;
    let varSum = 0;
    for (let i = start; i < end; i++) {
      const d = arr[i] - mean;
      varSum += d * d;
    }
    return { mean, std: Math.sqrt(varSum / len) };
  }

  function computeVoiceFeatures(samples) {
    const n = samples.length;
    const hasRich = samples.some((s) => Number.isFinite(s.speechDb));

    let voice = new Float32Array(n);
    let dynDb = 0;

    if (hasRich) {
      const speechDbArr = samples.map((s) =>
        Number.isFinite(s.speechDb) ? s.speechDb : -95
      );
      const contrastArr = samples.map((s) =>
        Number.isFinite(s.contrastDb) ? s.contrastDb : 0
      );
      const harmArr = samples.map((s) =>
        Number.isFinite(s.harmonicity) ? s.harmonicity : 0
      );

      const nSpeech = normalizeSeries(speechDbArr, 0.15, 0.90, 2.5);
      const nContrast = normalizeSeries(contrastArr, 0.20, 0.85, 1.5);
      const nHarm = normalizeSeries(harmArr, 0.20, 0.85, 0.04);
      dynDb = nSpeech.spread;

      if (!nSpeech.valid) {
        return { values: null, onsets: null, stdA: 0, activeFrac: 0, dynDb };
      }

      const wSpeech = 0.55 + (nContrast.valid ? 0 : 0.3) + (nHarm.valid ? 0 : 0.15);
      const wContrast = nContrast.valid ? 0.30 : 0;
      const wHarm = nHarm.valid ? 0.15 : 0;

      for (let i = 0; i < n; i++) {
        let v =
          wSpeech * nSpeech.values[i] +
          wContrast * nContrast.values[i] +
          wHarm * nHarm.values[i];
        if (nSpeech.values[i] < 0.08) v *= 0.25;
        voice[i] = v;
      }
    } else {
      const rawArr = samples.map((s) => (Number.isFinite(s.raw) ? s.raw : 0));
      const nRaw = normalizeSeries(rawArr, 0.20, 0.90, 0.05);
      dynDb = nRaw.spread;
      if (!nRaw.valid) {
        return { values: null, onsets: null, stdA: 0, activeFrac: 0, dynDb };
      }
      voice = nRaw.values;
    }

    const smooth = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const prevOk = i > 0 && samples[i].t - samples[i - 1].t < 0.35;
      const nextOk = i < n - 1 && samples[i + 1].t - samples[i].t < 0.35;
      if (prevOk && nextOk) {
        smooth[i] = 0.25 * voice[i - 1] + 0.5 * voice[i] + 0.25 * voice[i + 1];
      } else {
        smooth[i] = voice[i];
      }
    }

    const onsets = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let prevMin = smooth[i];
      let foundPrev = false;
      for (let back = 1; back <= 4 && i - back >= 0; back++) {
        const dt = samples[i].t - samples[i - back].t;
        if (dt < 0 || dt > 0.65) break;
        foundPrev = true;
        if (smooth[i - back] < prevMin) prevMin = smooth[i - back];
      }
      onsets[i] = foundPrev ? Math.max(0, smooth[i] - prevMin) : 0;
    }

    let activeCount = 0;
    for (let i = 0; i < n; i++) {
      if (smooth[i] >= 0.42) activeCount++;
    }

    const fullStats = sliceStats(smooth, 0, n);
    const onsetStats = sliceStats(onsets, 0, n);

    return {
      values: smooth,
      meanA: fullStats.mean,
      stdA: fullStats.std,
      onsets,
      meanOnset: onsetStats.mean,
      stdOnset: onsetStats.std,
      activeFrac: activeCount / n,
      dynDb,
    };
  }

  function makeActiveLookup(merged, minTime, maxTime, stepSec) {
    const span = maxTime - minTime;
    if (span <= 600) {
      const origin = Math.floor(minTime / stepSec) * stepSec;
      const len = Math.max(1, Math.ceil((maxTime - origin) / stepSec) + 2);
      const table = new Uint8Array(len);
      for (let i = 0; i < merged.length; i++) {
        const s = merged[i][0];
        const e = merged[i][1];
        if (e < origin || s > maxTime) continue;
        const idxStart = Math.max(0, Math.floor((s - origin) / stepSec));
        const idxEnd = Math.min(len - 1, Math.floor((e - origin) / stepSec));
        for (let k = idxStart; k <= idxEnd; k++) {
          table[k] = 1;
        }
      }
      return (t) => {
        const idx = Math.floor((t - origin) / stepSec);
        if (idx < 0 || idx >= len) return 0;
        return table[idx];
      };
    }

    return (t) => {
      let lo = 0;
      let hi = merged.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const seg = merged[mid];
        if (t < seg[0]) {
          hi = mid - 1;
        } else if (t > seg[1]) {
          lo = mid + 1;
        } else {
          return 1;
        }
      }
      return 0;
    };
  }

  function countDistinctOnsetsInWindow(times, shift, isOrigActive) {
    let transitions = 0;
    let prev = 0;
    for (let i = 0; i < times.length; i++) {
      const curr = isOrigActive(times[i] - shift);
      if (curr === 1 && prev === 0) transitions++;
      prev = curr;
    }
    return transitions;
  }

  function computeHalfCorr(a, times, start, end, shift, isOrigActive, isOrigOnset, o, useOnset) {
    const len = end - start;
    if (len < 20) return { valid: false, r: 0 };
    const aStats = sliceStats(a, start, end);
    if (aStats.std < 0.08) return { valid: false, r: 0 };

    let kLevel = 0;
    let sumA = 0;
    let kOnset = 0;
    let sumO = 0;
    for (let i = start; i < end; i++) {
      const refT = times[i] - shift;
      if (isOrigActive(refT)) {
        kLevel++;
        sumA += a[i];
      }
      if (useOnset && isOrigOnset(refT)) {
        kOnset++;
        sumO += o[i];
      }
    }

    const pL = kLevel / len;
    if (pL < 0.05 || pL > 0.95) return { valid: false, r: 0 };
    const rLevel = (sumA / len - aStats.mean * pL) / (aStats.std * Math.sqrt(pL * (1 - pL)));

    if (useOnset && kOnset >= 2 && len - kOnset >= 4) {
      const oStats = sliceStats(o, start, end);
      if (oStats.std >= 0.04) {
        const pO = kOnset / len;
        const rOnset = (sumO / len - oStats.mean * pO) / (oStats.std * Math.sqrt(pO * (1 - pO)));
        return { valid: true, r: 0.72 * rLevel + 0.28 * rOnset };
      }
    }

    return { valid: true, r: rLevel };
  }

  function estimateOffset(rawCues, samples, options = {}) {
    const stepSec = options.stepSec || DEFAULT_STEP_SEC;
    const maxOffsetSec = options.maxOffsetSec || DEFAULT_MAX_OFFSET_SEC;
    const minSamples = options.minSamples || 100;

    if (!Array.isArray(samples) || samples.length < minSamples) {
      return {
        ready: false,
        reason: 'gathering_audio',
        sampleCount: Array.isArray(samples) ? samples.length : 0,
      };
    }

    const merged = mergeIntervals(rawCues);
    if (merged.length === 0) {
      return { ready: false, reason: 'no_cues', sampleCount: samples.length };
    }

    const feat = computeVoiceFeatures(samples);
    if (!feat.values || feat.stdA < 0.12) {
      return {
        ready: false,
        reason: 'low_variance',
        sampleCount: samples.length,
        stdA: feat.stdA,
        dynDb: feat.dynDb,
      };
    }

    if (feat.activeFrac < 0.05 || feat.activeFrac > 0.95) {
      return {
        ready: false,
        reason: 'flat_activity',
        sampleCount: samples.length,
        activeFrac: feat.activeFrac,
        dynDb: feat.dynDb,
      };
    }

    const n = samples.length;
    const times = new Float64Array(n);
    let minT = Infinity;
    let maxT = -Infinity;
    for (let i = 0; i < n; i++) {
      const t = samples[i].t;
      times[i] = t;
      if (t < minT) minT = t;
      if (t > maxT) maxT = t;
    }

    const lookupMin = minT - maxOffsetSec - 1;
    const lookupMax = maxT + maxOffsetSec + 1;
    const isOrigActive = makeActiveLookup(merged, lookupMin, lookupMax, stepSec);
    const onsetIntervals = buildOnsetIntervals(merged, 0.25, 0.25, 0.35);
    const isOrigOnset = makeActiveLookup(onsetIntervals, lookupMin, lookupMax, stepSec);

    const a = feat.values;
    const meanA = feat.meanA;
    const stdA = feat.stdA;
    const o = feat.onsets;
    const meanO = feat.meanOnset;
    const stdO = feat.stdOnset;
    const useOnset = stdO >= 0.05;

    const halfSteps = Math.round(maxOffsetSec / stepSec);
    const numShifts = halfSteps * 2 + 1;
    const scores = new Float64Array(numShifts);
    const levelRs = new Float64Array(numShifts);
    const onsetRs = new Float64Array(numShifts);
    const minActiveSamples = Math.max(8, Math.floor(n * 0.05));

    let bestIdx = -1;
    let bestAdjScore = -Infinity;
    let bestScore = -Infinity;
    let bestShift = 0;
    let bestSubFrac = 0;

    for (let sIdx = 0; sIdx < numShifts; sIdx++) {
      const shift = (sIdx - halfSteps) * stepSec;
      let kLevel = 0;
      let sumAWhenSub = 0;
      let kOnset = 0;
      let sumOWhenOnset = 0;

      for (let i = 0; i < n; i++) {
        const refT = times[i] - shift;
        if (isOrigActive(refT)) {
          kLevel++;
          sumAWhenSub += a[i];
        }
        if (useOnset && isOrigOnset(refT)) {
          kOnset++;
          sumOWhenOnset += o[i];
        }
      }

      if (kLevel < minActiveSamples || n - kLevel < minActiveSamples) {
        scores[sIdx] = -Infinity;
        continue;
      }

      const pL = kLevel / n;
      const stdSL = Math.sqrt(pL * (1 - pL));
      const rLevel = (sumAWhenSub / n - meanA * pL) / (stdA * stdSL);
      levelRs[sIdx] = rLevel;

      let combined = rLevel;
      let rOnset = 0;
      if (useOnset && kOnset >= 4 && n - kOnset >= 5) {
        const pO = kOnset / n;
        const stdSO = Math.sqrt(pO * (1 - pO));
        rOnset = (sumOWhenOnset / n - meanO * pO) / (stdO * stdSO);
        onsetRs[sIdx] = rOnset;
        combined = 0.72 * rLevel + 0.28 * rOnset;
      }

      scores[sIdx] = combined;
      const adj = combined - 0.0001 * Math.abs(shift);
      if (adj > bestAdjScore) {
        bestAdjScore = adj;
        bestScore = combined;
        bestIdx = sIdx;
        bestShift = shift;
        bestSubFrac = pL;
      }
    }

    if (bestIdx === -1) {
      return {
        ready: false,
        reason: 'no_overlapping_cues',
        sampleCount: n,
        dynDb: feat.dynDb,
      };
    }

    // Empirical null distribution outside the main peak lobe (>= 3.0 s away).
    const minSep = Math.round(MIN_PEAK_SEPARATION_SEC / stepSec);
    const maxSep = Math.round(MAX_PEAK_HALF_WIDTH_SEC / stepSec);
    const lobeFloor = Math.max(0, bestScore * 0.45);

    let leftEdge = Math.max(0, bestIdx - minSep);
    while (leftEdge > Math.max(0, bestIdx - maxSep) && scores[leftEdge] > lobeFloor) {
      leftEdge--;
    }
    let rightEdge = Math.min(numShifts - 1, bestIdx + minSep);
    while (rightEdge < Math.min(numShifts - 1, bestIdx + maxSep) && scores[rightEdge] > lobeFloor) {
      rightEdge++;
    }

    let bgCount = 0;
    let bgSum = 0;
    let secondBest = -Infinity;
    for (let sIdx = 0; sIdx < numShifts; sIdx++) {
      if (sIdx >= leftEdge && sIdx <= rightEdge) continue;
      const sc = scores[sIdx];
      if (!Number.isFinite(sc)) continue;
      bgCount++;
      bgSum += sc;
      if (sc > secondBest) secondBest = sc;
    }
    if (!Number.isFinite(secondBest)) secondBest = 0;

    let bgStd = 0.15;
    let bgMean = 0;
    if (bgCount >= 20) {
      bgMean = bgSum / bgCount;
      let varSum = 0;
      for (let sIdx = 0; sIdx < numShifts; sIdx++) {
        if (sIdx >= leftEdge && sIdx <= rightEdge) continue;
        const sc = scores[sIdx];
        if (!Number.isFinite(sc)) continue;
        const d = sc - bgMean;
        varSum += d * d;
      }
      bgStd = Math.max(0.05, Math.sqrt(varSum / bgCount));
    }

    const zScore = (bestScore - bgMean) / bgStd;

    // Split-half validation: true offset must hold up independently in BOTH halves.
    const mid = Math.floor(n / 2);
    const h1 = computeHalfCorr(a, times, 0, mid, bestShift, isOrigActive, isOrigOnset, o, useOnset);
    const h2 = computeHalfCorr(a, times, mid, n, bestShift, isOrigActive, isOrigOnset, o, useOnset);
    const splitValid = h1.valid && h2.valid;
    const minHalfR = splitValid ? Math.min(h1.r, h2.r) : 0;

    const lineTransitions = countDistinctOnsetsInWindow(times, bestShift, isOrigActive);

    // Quadratic sub-step refinement.
    let refinedShift = bestShift;
    if (bestIdx > 0 && bestIdx < numShifts - 1) {
      const y0 = scores[bestIdx - 1];
      const y1 = scores[bestIdx];
      const y2 = scores[bestIdx + 1];
      if (Number.isFinite(y0) && Number.isFinite(y1) && Number.isFinite(y2)) {
        const denom = y0 - 2 * y1 + y2;
        if (Math.abs(denom) > 1e-6) {
          const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
          refinedShift = bestShift + delta * stepSec;
        }
      }
    }

    const offsetMs = Math.round(refinedShift / 0.05) * 50;
    const margin = bestScore - Math.max(0, secondBest);
    const nearEdge = Math.abs(bestShift) >= maxOffsetSec - 1.0;

    // 1. Ultra-fast lock on clean, unambiguous dialogue (~16 s).
    const ultraFastLock =
      n >= 160 &&
      lineTransitions >= 5 &&
      splitValid &&
      zScore >= 4.6 &&
      bestScore >= 0.45 &&
      minHalfR >= 0.32 &&
      margin >= 0.15;

    // 2. Strong lock on normal TV/movie dialogue (~22–35 s).
    const strongLock =
      n >= 220 &&
      lineTransitions >= 6 &&
      splitValid &&
      zScore >= 4.2 &&
      bestScore >= 0.30 &&
      minHalfR >= 0.22 &&
      margin >= 0.08;

    // 3. Statistical lock for noisy real-world audio (hospital hum/music/whispers)
    // where raw r sits around 0.22–0.30 while z >= 4.0 and BOTH halves agree across 10+ lines.
    const statLock =
      n >= 350 &&
      lineTransitions >= 10 &&
      splitValid &&
      zScore >= 4.2 &&
      bestScore >= 0.22 &&
      minHalfR >= 0.18 &&
      margin >= 0.06;

    return {
      ready: true,
      confident: ultraFastLock || strongLock || statLock,
      sampleCount: n,
      offsetMs,
      shiftSec: offsetMs / 1000,
      bestR: bestScore,
      levelR: levelRs[bestIdx],
      onsetR: onsetRs[bestIdx],
      secondBestR: secondBest,
      margin,
      zScore,
      splitValid,
      half1R: h1.r,
      half2R: h2.r,
      minHalfR,
      lineTransitions,
      activeFrac: feat.activeFrac,
      subFrac: bestSubFrac,
      stdA: feat.stdA,
      dynDb: feat.dynDb,
      nearEdge,
    };
  }

  const CANDIDATE_RATES = [1, 25 / 23.976, 23.976 / 25];

  function estimateOffsetWithRate(rawCues, samples, options = {}) {
    const base = estimateOffset(rawCues, samples, options);
    base.rate = 1;

    // Fast path: crisp lock at normal 1.000x speed.
    if (base.ready && base.confident && base.zScore >= 4.8 && base.bestR >= 0.50) {
      return base;
    }

    // Only test alternate NTSC/PAL FPS ratios once enough audio is collected (>= 30 s)
    // so short clips cannot hallucinate a framerate switch.
    if (!Array.isArray(samples) || samples.length < 300) {
      return base;
    }

    let best = base;
    for (let i = 1; i < CANDIDATE_RATES.length; i++) {
      const rate = CANDIDATE_RATES[i];
      const scaled = rawCues.map((pair) => [pair[0] * rate, pair[1] * rate]);
      const alt = estimateOffset(scaled, samples, options);
      alt.rate = rate;
      if (!alt.ready) continue;

      if (alt.confident) {
        const clearlyBetter =
          !best.confident ||
          (alt.bestR >= best.bestR + 0.08 && alt.zScore >= best.zScore + 0.8);
        if (clearlyBetter) {
          best = alt;
        }
      } else if (!best.confident && (!best.ready || alt.zScore > best.zScore + 0.4)) {
        best = alt;
      }
    }

    return best;
  }

  return {
    mergeIntervals,
    buildOnsetIntervals,
    estimateOffset,
    estimateOffsetWithRate,
  };
});
