(() => {
  'use strict';

  if (window.__stsInjectorLoaded) return;
  window.__stsInjectorLoaded = true;

  const MAX_TEXT_BYTES = 2 * 1024 * 1024;
  const MAX_BUFFER = 30;
  const pending = [];
  let contentReady = false;

  const SUB_URL_RE =
    /(\.(vtt|srt|ass|ssa|ttml|dfxp)(\?|#|$))|(subtitles?|captions?|webvtt|subrip|timedtext|ttml|opensubtitles|subdl|wyzie)/i;
  const SKIP_URL_RE =
    /(\.(mp4|m4s|m4v|mkv|webm|avi|ts|m3u8|mpd|mp3|aac|ogg|wav|jpg|jpeg|png|gif|webp|avif|svg|ico|woff2?|ttf|eot|css|wasm|js)(\?|#|$))/i;
  const SUB_CONTENT_RE =
    /(^\uFEFF?\s*WEBVTT\b|\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3}|\[Events\][\s\S]{0,600}Dialogue:|<p\b[^>]*\bbegin\s*=)/i;

  function emit(url, text, contentType) {
    if (!text || text.length < 16 || text.length > MAX_TEXT_BYTES) return;
    const sample = text.slice(0, 4096);
    const looksLikeJsonSubs =
      sample.trimStart().startsWith('[') &&
      /"(start|startTime|from)"/i.test(sample) &&
      /"(end|endTime|to|duration)"/i.test(sample) &&
      /"(text|content|caption|body)"/i.test(sample);
    if (!SUB_CONTENT_RE.test(sample) && !looksLikeJsonSubs) return;

    const msg = {
      __sts: 'SUB_DATA',
      url: typeof url === 'string' ? url : '',
      contentType: typeof contentType === 'string' ? contentType : '',
      text,
    };

    if (contentReady) {
      try {
        window.postMessage(msg, '*');
      } catch (_) {}
    } else {
      pending.push(msg);
      if (pending.length > MAX_BUFFER) pending.shift();
    }
  }

  function maybeProcessUrl(url, contentType) {
    const ct = (contentType || '').toLowerCase();
    const u = typeof url === 'string' ? url : '';
    if (SKIP_URL_RE.test(u) && !/vtt|srt|subrip|ttml/i.test(ct)) return false;
    if (
      ct.includes('video/') ||
      ct.includes('audio/') ||
      ct.includes('image/') ||
      ct.includes('font/') ||
      ct.includes('javascript') ||
      ct.includes('text/css') ||
      ct.includes('text/html') ||
      ct.includes('mpegurl') ||
      ct.includes('dash+xml')
    ) {
      return false;
    }
    if (
      /vtt|srt|subrip|ttml|dfxp|x-sub/i.test(ct) ||
      SUB_URL_RE.test(u) ||
      ct.includes('text/plain') ||
      ct.includes('octet-stream') ||
      ct.includes('json') ||
      ct.includes('xml') ||
      u.startsWith('blob:')
    ) {
      return true;
    }
    return false;
  }

  // Listen for handshake from isolated-world content.js
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__sts !== 'READY') return;
    contentReady = true;
    while (pending.length > 0) {
      const m = pending.shift();
      try {
        window.postMessage(m, '*');
      } catch (_) {}
    }
  });

  // Intercept fetch() non-destructively using response.clone()
  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch;
    window.fetch = function (...args) {
      const req = args[0];
      const reqUrl = typeof req === 'string' ? req : req && req.url ? req.url : '';
      const promise = origFetch.apply(this, args);

      promise
        .then((res) => {
          try {
            if (!res || !res.ok || res.type === 'opaque') return;
            const resUrl = res.url || reqUrl;
            const ct = res.headers ? res.headers.get('content-type') || '' : '';
            const cl = res.headers ? Number(res.headers.get('content-length') || 0) : 0;
            if (cl > MAX_TEXT_BYTES) return;
            if (!maybeProcessUrl(resUrl, ct)) return;

            const clone = res.clone();
            clone
              .text()
              .then((text) => emit(resUrl, text, ct))
              .catch(() => {});
          } catch (_) {}
        })
        .catch(() => {});

      return promise;
    };
  }

  // Intercept XMLHttpRequest non-destructively
  if (typeof window.XMLHttpRequest === 'function') {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
      try {
        this.__stsUrl = typeof url === 'string' ? url : String(url || '');
      } catch (_) {}
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function () {
      try {
        this.addEventListener('load', function () {
          try {
            if (this.status < 200 || this.status >= 300) return;
            const url = this.responseURL || this.__stsUrl || '';
            const ct = this.getResponseHeader
              ? this.getResponseHeader('content-type') || ''
              : '';
            if (!maybeProcessUrl(url, ct)) return;

            const rt = this.responseType || '';
            if (rt === '' || rt === 'text') {
              if (typeof this.responseText === 'string') {
                emit(url, this.responseText, ct);
              }
            } else if (rt === 'arraybuffer' && this.response) {
              if (this.response.byteLength <= MAX_TEXT_BYTES) {
                const text = new TextDecoder('utf-8').decode(this.response);
                emit(url, text, ct);
              }
            } else if (rt === 'blob' && this.response) {
              if (this.response.size <= MAX_TEXT_BYTES && typeof this.response.text === 'function') {
                this.response
                  .text()
                  .then((text) => emit(url, text, ct))
                  .catch(() => {});
              }
            }
          } catch (_) {}
        });
      } catch (_) {}
      return origSend.apply(this, arguments);
    };
  }
})();
