(() => {
  'use strict';

  if (window.__stsInjectorLoaded) return;
  window.__stsInjectorLoaded = true;

  const MAX_TEXT_BYTES = 1024 * 1024;
  const PEEK_BYTES = 4096;
  const MAX_BUFFER = 30;
  const pending = [];
  let contentReady = false;

  const SUB_URL_RE =
    /(\.(vtt|srt|ass|ssa|ttml|dfxp)(\?|#|$))|(subtitles?|captions?|webvtt|subrip|timedtext|ttml|opensubtitles|subdl|wyzie)/i;
  const SKIP_URL_RE =
    /(\.(mp4|m4s|m4v|mkv|webm|avi|ts|m3u8|mpd|mp3|aac|ogg|wav|jpg|jpeg|png|gif|webp|avif|svg|ico|woff2?|ttf|eot|css|wasm|js)(\?|#|$))/i;
  const SUB_CONTENT_RE =
    /(^\uFEFF?\s*WEBVTT\b|\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{2,3}|\[Events\][\s\S]{0,600}Dialogue:|<p\b[^>]*\bbegin\s*=)/i;

  function looksLikeSubtitleSample(sample) {
    if (!sample) return false;
    if (SUB_CONTENT_RE.test(sample)) return true;
    const trimmed = sample.trimStart();
    return (
      trimmed.startsWith('[') &&
      /"(start|startTime|from)"/i.test(sample) &&
      /"(end|endTime|to|duration)"/i.test(sample) &&
      /"(text|content|caption|body)"/i.test(sample)
    );
  }

  function emit(url, text, contentType) {
    if (!text || text.length < 16 || text.length > MAX_TEXT_BYTES) return;
    if (!looksLikeSubtitleSample(text.slice(0, PEEK_BYTES))) return;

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

  function classifyUrl(url, contentType) {
    const ct = (contentType || '').toLowerCase();
    const u = typeof url === 'string' ? url : '';
    if (SKIP_URL_RE.test(u) && !/vtt|srt|subrip|ttml/i.test(ct)) return 'skip';
    if (
      ct.includes('video/') ||
      ct.includes('audio/') ||
      ct.includes('image/') ||
      ct.includes('font/') ||
      ct.includes('javascript') ||
      ct.includes('text/css') ||
      ct.includes('text/html') ||
      ct.includes('mpegurl') ||
      ct.includes('dash+xml') ||
      ct.includes('wasm')
    ) {
      return 'skip';
    }
    if (/vtt|srt|subrip|ttml|dfxp|x-sub/i.test(ct) || SUB_URL_RE.test(u)) {
      return 'sure';
    }
    if (ct.includes('text/plain')) {
      return 'peek';
    }
    return 'skip';
  }

  // Peek at most PEEK_BYTES before buffering the rest of a text/plain response,
  // so disguised HLS video segments are cancelled immediately without cloning MBs.
  async function readIfSubtitle(res, resUrl, ct, mode) {
    let clone;
    try {
      clone = res.clone();
    } catch (_) {
      return;
    }

    if (mode === 'sure' || !clone.body || typeof clone.body.getReader !== 'function') {
      if (mode === 'peek') {
        const cl = res.headers ? Number(res.headers.get('content-length') || 0) : 0;
        if (!cl || cl > MAX_TEXT_BYTES) return;
      }
      try {
        const text = await clone.text();
        emit(resUrl, text, ct);
      } catch (_) {}
      return;
    }

    const reader = clone.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const chunks = [];
    let totalBytes = 0;
    let headerChecked = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        totalBytes += value.byteLength;
        if (totalBytes > MAX_TEXT_BYTES) {
          await reader.cancel();
          return;
        }
        chunks.push(decoder.decode(value, { stream: true }));

        if (!headerChecked && totalBytes >= 512) {
          headerChecked = true;
          const preview = chunks.join('').slice(0, PEEK_BYTES);
          if (!looksLikeSubtitleSample(preview)) {
            await reader.cancel();
            return;
          }
        }
      }
      chunks.push(decoder.decode());
      emit(resUrl, chunks.join(''), ct);
    } catch (_) {
      try {
        await reader.cancel();
      } catch (_) {}
    }
  }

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
            const mode = classifyUrl(resUrl, ct);
            if (mode === 'skip') return;
            readIfSubtitle(res, resUrl, ct, mode);
          } catch (_) {}
        })
        .catch(() => {});

      return promise;
    };
  }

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
            const mode = classifyUrl(url, ct);
            if (mode === 'skip') return;

            const rt = this.responseType || '';
            if (rt === '' || rt === 'text') {
              if (typeof this.responseText === 'string' && this.responseText.length <= MAX_TEXT_BYTES) {
                emit(url, this.responseText, ct);
              }
            } else if (rt === 'arraybuffer' && this.response) {
              if (this.response.byteLength <= MAX_TEXT_BYTES) {
                const head = new TextDecoder('utf-8').decode(
                  this.response.slice(0, Math.min(PEEK_BYTES, this.response.byteLength))
                );
                if (mode === 'sure' || looksLikeSubtitleSample(head)) {
                  emit(url, new TextDecoder('utf-8').decode(this.response), ct);
                }
              }
            } else if (rt === 'blob' && this.response) {
              if (this.response.size <= MAX_TEXT_BYTES && typeof this.response.text === 'function') {
                this.response
                  .slice(0, PEEK_BYTES)
                  .text()
                  .then((head) => {
                    if (mode === 'sure' || looksLikeSubtitleSample(head)) {
                      return this.response.text().then((text) => emit(url, text, ct));
                    }
                  })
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
