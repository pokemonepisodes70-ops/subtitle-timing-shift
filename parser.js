(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SubSyncParser = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function decodeEntities(str) {
    return str
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&nbsp;/gi, ' ')
      .replace(/&#(\d+);/g, (_, code) => {
        const n = Number(code);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
      })
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
        const n = parseInt(hex, 16);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
      });
  }

  function cleanCueText(raw) {
    if (!raw) return '';
    return decodeEntities(
      String(raw)
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/\\N|\\n/g, '\n')
        .replace(/\{[^}]*\}/g, '')
        .replace(/<[^>]*>/g, '')
    )
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .filter(Boolean)
      .join('\n')
      .trim();
  }

  function parseTimestamp(str) {
    if (str === null || str === undefined) return NaN;
    const s = String(str).trim();
    if (!s) return NaN;

    // TTML offsets like "12.5s" or "12500ms"
    let m = s.match(/^(\d+(?:\.\d+)?)ms$/i);
    if (m) return Number(m[1]) / 1000;
    m = s.match(/^(\d+(?:\.\d+)?)s$/i);
    if (m) return Number(m[1]);

    // HH:MM:SS(.|,)mmm or MM:SS(.|,)mmm or H:MM:SS.cc (ASS)
    m = s.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,:](\d{1,3}))?$/);
    if (!m) return NaN;
    const hrs = m[1] ? Number(m[1]) : 0;
    const mins = Number(m[2]);
    const secs = Number(m[3]);
    let frac = 0;
    if (m[4] !== undefined) {
      frac = Number(m[4]) / Math.pow(10, m[4].length);
    }
    return hrs * 3600 + mins * 60 + secs + frac;
  }

  function parseVttOrSrt(text) {
    const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const blocks = clean.split(/\n{2,}/);
    const cues = [];

    for (let i = 0; i < blocks.length; i++) {
      const lines = blocks[i].split('\n').map((l) => l.trimEnd());
      if (lines.length === 0) continue;

      const head = lines[0].trim();
      if (/^(WEBVTT|NOTE\b|STYLE\b|REGION\b)/i.test(head)) continue;

      let timeLineIdx = -1;
      for (let j = 0; j < Math.min(3, lines.length); j++) {
        if (lines[j].includes('-->')) {
          timeLineIdx = j;
          break;
        }
      }
      if (timeLineIdx === -1) continue;

      const parts = lines[timeLineIdx].split('-->');
      if (parts.length < 2) continue;

      const start = parseTimestamp(parts[0]);
      const endToken = parts[1].trim().split(/\s+/)[0];
      const end = parseTimestamp(endToken);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

      const cueText = cleanCueText(lines.slice(timeLineIdx + 1).join('\n'));
      if (!cueText) continue;

      cues.push({ start, end, text: cueText });
    }

    return cues;
  }

  function parseAss(text) {
    const clean = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = clean.split('\n');
    let inEvents = false;
    let format = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
    const cues = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (/^\[Events\]/i.test(line)) {
        inEvents = true;
        continue;
      }
      if (inEvents && /^\[[^\]]+\]/.test(line)) break;
      if (!inEvents) continue;

      if (/^Format:/i.test(line)) {
        format = line
          .slice(7)
          .split(',')
          .map((s) => s.trim().toLowerCase());
        continue;
      }

      if (/^Dialogue:/i.test(line)) {
        const rest = line.slice(9).trim();
        const cols = [];
        let cursor = 0;
        for (let c = 0; c < format.length - 1; c++) {
          const comma = rest.indexOf(',', cursor);
          if (comma === -1) break;
          cols.push(rest.slice(cursor, comma).trim());
          cursor = comma + 1;
        }
        cols.push(rest.slice(cursor));

        const sIdx = format.indexOf('start');
        const eIdx = format.indexOf('end');
        const tIdx = format.indexOf('text');
        if (sIdx === -1 || eIdx === -1 || tIdx === -1) continue;

        const start = parseTimestamp(cols[sIdx]);
        const end = parseTimestamp(cols[eIdx]);
        const cueText = cleanCueText(cols[tIdx]);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || !cueText) continue;

        cues.push({ start, end, text: cueText });
      }
    }

    return cues;
  }

  function parseTtml(text) {
    const cues = [];
    const re = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let m;
    while ((m = re.exec(text)) !== null) {
      const attrs = m[1];
      const beginMatch = attrs.match(/\bbegin\s*=\s*["']([^"']+)["']/i);
      if (!beginMatch) continue;
      const start = parseTimestamp(beginMatch[1]);
      if (!Number.isFinite(start)) continue;

      let end = NaN;
      const endMatch = attrs.match(/\bend\s*=\s*["']([^"']+)["']/i);
      if (endMatch) {
        end = parseTimestamp(endMatch[1]);
      } else {
        const durMatch = attrs.match(/\bdur\s*=\s*["']([^"']+)["']/i);
        if (durMatch) {
          const dur = parseTimestamp(durMatch[1]);
          if (Number.isFinite(dur)) end = start + dur;
        }
      }
      if (!Number.isFinite(end) || end <= start) continue;

      const cueText = cleanCueText(m[2]);
      if (!cueText) continue;
      cues.push({ start, end, text: cueText });
    }
    return cues;
  }

  function parseJsonSubs(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      return [];
    }
    if (!Array.isArray(data) || data.length < 5) return [];

    const rawCues = [];
    let maxEnd = 0;
    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      if (!item || typeof item !== 'object') continue;
      const sVal = item.start ?? item.startTime ?? item.from;
      const eVal = item.end ?? item.endTime ?? item.to;
      const dVal = item.duration ?? item.dur;
      const tVal = item.text ?? item.content ?? item.caption ?? item.body;
      if (typeof tVal !== 'string') continue;

      const start = typeof sVal === 'number' ? sVal : parseTimestamp(sVal);
      let end = eVal !== undefined ? (typeof eVal === 'number' ? eVal : parseTimestamp(eVal)) : NaN;
      if (!Number.isFinite(end) && dVal !== undefined) {
        const dur = typeof dVal === 'number' ? dVal : parseTimestamp(dVal);
        if (Number.isFinite(start) && Number.isFinite(dur)) end = start + dur;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
      const cueText = cleanCueText(tVal);
      if (!cueText) continue;
      rawCues.push({ start, end, text: cueText });
      if (end > maxEnd) maxEnd = end;
    }

    if (rawCues.length < 5) return [];
    // Heuristic: values > 36000 (10 hours in seconds) are milliseconds.
    const scale = maxEnd > 36000 ? 0.001 : 1;
    return rawCues.map((c) => ({
      start: c.start * scale,
      end: c.end * scale,
      text: c.text,
    }));
  }

  function parseSubtitles(text, contentType = '') {
    if (typeof text !== 'string' || text.length < 16) {
      return { format: null, cues: [] };
    }
    const sample = text.slice(0, 4096);
    const trimmed = sample.replace(/^\uFEFF/, '').trimStart();

    if (trimmed.startsWith('[')) {
      const cues = parseJsonSubs(text);
      if (cues.length > 0) return { format: 'json', cues };
    }
    if (/\[Events\][\s\S]{0,600}Dialogue:/i.test(sample)) {
      const cues = parseAss(text);
      if (cues.length > 0) return { format: 'ass', cues };
    }
    if (/<p\b[^>]*\bbegin\s*=/i.test(sample) || /ttml|dfxp/i.test(contentType)) {
      const cues = parseTtml(text);
      if (cues.length > 0) return { format: 'ttml', cues };
    }
    if (sample.includes('-->')) {
      const cues = parseVttOrSrt(text);
      if (cues.length > 0) {
        return {
          format: /^WEBVTT\b/i.test(trimmed) ? 'vtt' : 'srt',
          cues,
        };
      }
    }

    return { format: null, cues: [] };
  }

  function normalizeTrackKey(url) {
    if (!url || typeof url !== 'string') return 'unknown';
    if (url.startsWith('blob:')) return url;
    try {
      const u = new URL(url, 'http://localhost');
      // Only collapse explicit HLS/DASH chunked segment names (seg_001.vtt, chunk-12.vtt,
      // or zero-padded /0001.vtt) so distinct numeric subtitle IDs (12345.srt vs 67890.srt)
      // never get merged together.
      const cleanPath = u.pathname
        .replace(/([/_-])(?:seg|segment|chunk|part)[_-]?\d{1,6}(\.(?:vtt|srt))$/i, '$1*$2')
        .replace(/\/0\d{2,5}(\.(?:vtt|srt))$/i, '/*$1');
      return `${u.origin}${cleanPath}`;
    } catch (_) {
      return url.split('?')[0];
    }
  }

  function guessTrackLabel(url, index) {
    if (!url || url.startsWith('blob:')) return `Track ${index + 1}`;
    try {
      const u = new URL(url, 'http://localhost');
      const file = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
      const clean = file.replace(/\?.*$/, '').replace(/\.(vtt|srt|ass|ssa|ttml|dfxp)$/i, '');
      if (clean && clean !== '*' && clean.length <= 28) return clean;
      const langParam = u.searchParams.get('lang') || u.searchParams.get('language');
      if (langParam) return langParam.slice(0, 20);
    } catch (_) {}
    return `Track ${index + 1}`;
  }

  return {
    parseTimestamp,
    parseSubtitles,
    normalizeTrackKey,
    guessTrackLabel,
  };
});
