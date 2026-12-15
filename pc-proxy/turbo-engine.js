'use strict';

const http = require('http');
const https = require('https');
const { URL } = require('url');

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MIME_BY_EXT = {
  '.mkv': 'video/x-matroska',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.mov': 'video/quicktime',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.flv': 'video/x-flv',
  '.wmv': 'video/x-ms-wmv',
};

function guessMimeType(urlStr, fallback) {
  try {
    const pathname = new URL(urlStr).pathname.toLowerCase();
    for (const [ext, mime] of Object.entries(MIME_BY_EXT)) {
      if (pathname.endsWith(ext)) return mime;
    }
  } catch (_) {}
  return fallback || 'video/x-matroska';
}

function parseContentRangeTotal(header) {
  if (!header) return null;
  const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(header);
  return m ? parseInt(m[1], 10) : null;
}

class BandwidthMeter {
  constructor(windowMs = 2000) {
    this.windowMs = windowMs;
    this.samples = [];
    this.totalBytes = 0;
  }

  add(bytes) {
    if (bytes <= 0) return;
    const now = Date.now();
    this.totalBytes += bytes;
    this.samples.push({ t: now, b: bytes });
    this._prune(now);
  }

  _prune(now) {
    const cutoff = now - this.windowMs;
    while (this.samples.length > 0 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }
  }

  getBytesPerSec() {
    const now = Date.now();
    this._prune(now);
    if (this.samples.length === 0) return 0;
    let sum = 0;
    for (const s of this.samples) sum += s.b;
    const spanMs = Math.max(250, now - this.samples[0].t);
    const effectiveWindow = Math.min(this.windowMs, Math.max(spanMs, 500));
    return (sum / effectiveWindow) * 1000;
  }
}

class Chunk {
  constructor(index, start, end) {
    this.index = index;
    this.start = start;
    this.end = end;
    this.size = end - start + 1;
    this.buf = null;
    this.written = 0;
    this.status = 'pending'; // 'pending' | 'downloading' | 'complete' | 'error'
    this.error = null;
    this.retries = 0;
    this.abortController = null;
    this.waiters = new Set();
    this.lastAccess = Date.now();
  }

  notify() {
    if (this.waiters.size === 0) return;
    const list = Array.from(this.waiters);
    this.waiters.clear();
    for (const fn of list) fn();
  }

  waitForProgress(signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        return reject(new Error('Client aborted'));
      }
      const onWake = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        this.waiters.delete(onWake);
        reject(new Error('Client aborted'));
      };
      this.waiters.add(onWake);
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  abort() {
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch (_) {}
      this.abortController = null;
    }
  }

  reset() {
    this.abort();
    this.buf = null;
    this.written = 0;
    this.status = 'pending';
    this.error = null;
  }
}

class StreamSession {
  constructor(token, meta, engine) {
    this.token = token;
    this.upstreamUrl = meta.upstreamUrl;
    this.title = meta.title || meta.filename || token;
    this.customHeaders = meta.headers || {};
    this.engine = engine;

    this.resolvedUrl = null;
    this.totalSize = null;
    this.contentType = 'video/x-matroska';
    this.supportsRange = false;
    this.resolvedAt = 0;
    this._resolvePromise = null;

    this.chunkSize = Math.max(1, engine.getConfig().chunkSizeMB) * 1024 * 1024;
    this.totalChunks = 0;
    this.chunks = new Map(); // index -> Chunk
    this.activeDownloads = new Set(); // chunk indexes currently downloading
    this.activeReaders = new Map(); // readerId -> { bytePos, endPos, startedAt }
    this._nextReaderId = 1;

    this.downMeter = new BandwidthMeter(2000);
    this.upMeter = new BandwidthMeter(2000);
    this.lastActivity = Date.now();
    this.lastPlayPos = 0;
    this.destroyed = false;
  }

  touch() {
    this.lastActivity = Date.now();
  }

  async ensureResolved(forceRefresh = false) {
    this.touch();
    if (!forceRefresh && this.resolvedUrl && this.totalSize !== null) {
      return;
    }
    if (this._resolvePromise && !forceRefresh) {
      return this._resolvePromise;
    }

    this._resolvePromise = this._doResolve().finally(() => {
      this._resolvePromise = null;
    });
    return this._resolvePromise;
  }

  async _doResolve() {
    const maxRedirects = 8;
    let currentUrl = this.upstreamUrl;
    const cfg = this.engine.getConfig();

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const result = await this._probeUrl(currentUrl, cfg.requestTimeoutMs);
      if (result.redirectLocation) {
        currentUrl = new URL(result.redirectLocation, currentUrl).toString();
        continue;
      }

      this.resolvedUrl = currentUrl;
      this.resolvedAt = Date.now();
      this.contentType = result.contentType || guessMimeType(currentUrl);
      this.totalSize = result.totalSize;
      this.supportsRange = result.supportsRange && Number.isFinite(result.totalSize) && result.totalSize > 0;

      if (this.supportsRange) {
        this.chunkSize = Math.max(1, cfg.chunkSizeMB) * 1024 * 1024;
        this.totalChunks = Math.ceil(this.totalSize / this.chunkSize);
      }
      return;
    }

    throw new Error('Demasiadas redirecciones al resolver el enlace upstream');
  }

  _probeUrl(targetUrl, timeoutMs) {
    return new Promise((resolve, reject) => {
      const parsed = new URL(targetUrl);
      const isHttps = parsed.protocol === 'https:';
      const mod = isHttps ? https : http;
      const agent = isHttps ? this.engine.httpsAgent : this.engine.httpAgent;

      const headers = {
        'User-Agent': DEFAULT_UA,
        Accept: '*/*',
        Range: 'bytes=0-0',
        ...this.customHeaders,
      };

      const req = mod.request(
        parsed,
        {
          method: 'GET',
          headers,
          agent,
          timeout: timeoutMs,
        },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            return resolve({ redirectLocation: res.headers.location });
          }

          // Immediately stop downloading body beyond the probe
          res.destroy();

          if (status === 206) {
            const totalSize = parseContentRangeTotal(res.headers['content-range']);
            return resolve({
              supportsRange: true,
              totalSize,
              contentType: cleanContentType(res.headers['content-type'], targetUrl),
            });
          }

          if (status === 200) {
            const cl = res.headers['content-length'] ? parseInt(res.headers['content-length'], 10) : null;
            const acceptRanges = (res.headers['accept-ranges'] || '').toLowerCase() === 'bytes';
            return resolve({
              supportsRange: acceptRanges && Number.isFinite(cl) && cl > 0,
              totalSize: Number.isFinite(cl) ? cl : null,
              contentType: cleanContentType(res.headers['content-type'], targetUrl),
            });
          }

          reject(new Error(`Upstream respondió HTTP ${status} al resolver el stream`));
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error('Timeout resolviendo enlace de AllDebrid/Torrentio'));
      });
      req.on('error', reject);
      req.end();
    });
  }

  getOrCreateChunk(index) {
    let chunk = this.chunks.get(index);
    if (!chunk) {
      const start = index * this.chunkSize;
      const end = Math.min(this.totalSize - 1, start + this.chunkSize - 1);
      chunk = new Chunk(index, start, end);
      this.chunks.set(index, chunk);
    }
    chunk.lastAccess = Date.now();
    return chunk;
  }

  getBufferWindowChunks() {
    const cfg = this.engine.getConfig();
    const maxBytes = cfg.bufferSizeMB * 1024 * 1024;
    return Math.max(cfg.connections + 2, Math.floor(maxBytes / this.chunkSize));
  }

  registerReader(startByte, endByte) {
    const id = this._nextReaderId++;
    this.activeReaders.set(id, {
      bytePos: startByte,
      endPos: endByte,
      startedAt: Date.now(),
    });
    this.lastPlayPos = startByte;
    this.touch();
    this.schedule();
    return id;
  }

  updateReaderPos(readerId, bytePos) {
    const r = this.activeReaders.get(readerId);
    let crossedChunk = false;
    if (r) {
      const oldChunk = Math.floor(r.bytePos / this.chunkSize);
      const newChunk = Math.floor(bytePos / this.chunkSize);
      crossedChunk = oldChunk !== newChunk;
      r.bytePos = bytePos;
      this.lastPlayPos = bytePos;
    }
    this.touch();
    if (crossedChunk) {
      this.schedule();
    }
  }

  unregisterReader(readerId) {
    this.activeReaders.delete(readerId);
    this.touch();
    this.schedule();
  }

  schedule() {
    if (this.destroyed || !this.supportsRange || this.totalChunks === 0) return;

    const cfg = this.engine.getConfig();
    const maxConns = cfg.connections;
    const windowChunks = this.getBufferWindowChunks();

    if (this.activeReaders.size === 0) {
      // No active clients reading right now: keep existing buffered chunks briefly,
      // don't spin up new downloads unless a reader is active.
      return;
    }

    // Build ordered priority list of wanted chunks across active readers
    const wantedSet = new Set();
    const wantedOrder = [];

    const readers = Array.from(this.activeReaders.values());
    // Sort by newest/primary reader first so seeks get immediate priority
    readers.sort((a, b) => b.startedAt - a.startedAt);

    // 1. Immediate chunks currently needed by each active reader
    for (const r of readers) {
      const cIdx = Math.floor(r.bytePos / this.chunkSize);
      if (cIdx >= 0 && cIdx < this.totalChunks && !wantedSet.has(cIdx)) {
        wantedSet.add(cIdx);
        wantedOrder.push(cIdx);
      }
    }

    // 2. Read-ahead window for each reader (respecting reader's endPos for small probes!)
    for (const r of readers) {
      const startChunk = Math.floor(r.bytePos / this.chunkSize);
      const readerEndChunk = Math.floor(r.endPos / this.chunkSize);
      const maxAhead = Math.min(this.totalChunks - 1, readerEndChunk, startChunk + windowChunks);

      // If this looks like a tiny range probe (< 2 chunks), don't prefetch beyond it
      for (let idx = startChunk + 1; idx <= maxAhead; idx++) {
        if (!wantedSet.has(idx)) {
          wantedSet.add(idx);
          wantedOrder.push(idx);
        }
      }
    }

    // 3. Abort out-of-window active downloads so seeks pivot all connections immediately!
    for (const dlIdx of Array.from(this.activeDownloads)) {
      if (!wantedSet.has(dlIdx)) {
        const ch = this.chunks.get(dlIdx);
        if (ch && ch.status === 'downloading') {
          ch.abort();
          this.activeDownloads.delete(dlIdx);
          ch.reset();
        }
      }
    }

    // 4. Evict old/far chunks to keep RAM strictly within bufferSizeMB
    this._evictIfNeeded(wantedSet, cfg.keepBehindChunks);

    // 5. Fill up to maxConns parallel downloads
    for (const idx of wantedOrder) {
      if (this.activeDownloads.size >= maxConns) break;
      const ch = this.getOrCreateChunk(idx);
      if (ch.status === 'pending' || (ch.status === 'error' && ch.retries < 4)) {
        this._startChunkDownload(ch);
      }
    }
  }

  _evictIfNeeded(wantedSet, keepBehind) {
    const cfg = this.engine.getConfig();
    const maxBytes = cfg.bufferSizeMB * 1024 * 1024;

    // Pin chunk 0 and last chunk (MKV cues / MP4 moov atom)
    const pinned = new Set([0, this.totalChunks - 1]);

    // Also keep a few chunks behind each active reader for micro-rewinds
    const readers = Array.from(this.activeReaders.values());
    for (const r of readers) {
      const cIdx = Math.floor(r.bytePos / this.chunkSize);
      for (let k = Math.max(0, cIdx - keepBehind); k <= cIdx; k++) {
        pinned.add(k);
      }
    }

    let currentBytes = 0;
    for (const ch of this.chunks.values()) {
      if (ch.buf) currentBytes += ch.buf.length;
    }

    if (currentBytes <= maxBytes) return;

    // Evict chunks not in wantedSet and not pinned, oldest access first
    const evictable = [];
    for (const ch of this.chunks.values()) {
      if (ch.status === 'downloading') continue;
      if (wantedSet.has(ch.index) || pinned.has(ch.index)) continue;
      evictable.push(ch);
    }

    evictable.sort((a, b) => a.lastAccess - b.lastAccess);

    for (const ch of evictable) {
      if (currentBytes <= maxBytes * 0.9) break;
      if (ch.buf) currentBytes -= ch.buf.length;
      ch.reset();
      this.chunks.delete(ch.index);
    }
  }

  _startChunkDownload(chunk) {
    if (this.destroyed) return;
    if (this.activeDownloads.has(chunk.index)) return;

    chunk.status = 'downloading';
    chunk.error = null;
    chunk.written = 0;
    chunk.buf = Buffer.allocUnsafe(chunk.size);
    chunk.abortController = new AbortController();
    this.activeDownloads.add(chunk.index);

    const cfg = this.engine.getConfig();
    const parsed = new URL(this.resolvedUrl);
    const isHttps = parsed.protocol === 'https:';
    const mod = isHttps ? https : http;
    const agent = isHttps ? this.engine.httpsAgent : this.engine.httpAgent;

    const headers = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*',
      Range: `bytes=${chunk.start}-${chunk.end}`,
      ...this.customHeaders,
    };

    let finished = false;
    const cleanup = () => {
      if (finished) return false;
      finished = true;
      this.activeDownloads.delete(chunk.index);
      chunk.abortController = null;
      return true;
    };

    const failChunk = (err, canReResolve = false) => {
      if (!cleanup()) return;
      if (this.destroyed || (err && err.name === 'AbortError')) {
        chunk.reset();
        return;
      }

      chunk.retries += 1;
      if (chunk.retries <= 4) {
        const delayMs = Math.min(2000, 200 * Math.pow(2, chunk.retries - 1));
        chunk.status = 'pending';
        chunk.buf = null;
        chunk.written = 0;

        const doRetry = async () => {
          if (this.destroyed) return;
          if (canReResolve) {
            try {
              await this.ensureResolved(true);
            } catch (_) {}
          }
          this.schedule();
        };
        setTimeout(doRetry, delayMs);
      } else {
        chunk.status = 'error';
        chunk.error = err || new Error('Error descargando bloque');
        chunk.buf = null;
        chunk.notify();
        this.schedule();
      }
    };

    const req = mod.request(
      parsed,
      {
        method: 'GET',
        headers,
        agent,
        signal: chunk.abortController.signal,
        timeout: cfg.requestTimeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;

        // Follow rare per-request redirect if CDN balances across edge nodes
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          this.resolvedUrl = new URL(res.headers.location, this.resolvedUrl).toString();
          failChunk(new Error('CDN redirect'), false);
          return;
        }

        if (status === 403 || status === 404 || status === 410) {
          res.resume();
          failChunk(new Error(`CDN HTTP ${status}`), true);
          return;
        }

        if (status !== 206 && !(status === 200 && chunk.index === 0 && chunk.size === this.totalSize)) {
          res.resume();
          failChunk(new Error(`Respuesta inesperada del CDN: HTTP ${status}`), false);
          return;
        }

        res.on('data', (piece) => {
          if (finished || !chunk.buf) return;
          const remaining = chunk.size - chunk.written;
          if (remaining <= 0) return;
          const toCopy = Math.min(remaining, piece.length);
          piece.copy(chunk.buf, chunk.written, 0, toCopy);
          chunk.written += toCopy;
          this.downMeter.add(toCopy);
          this.engine.globalDownMeter.add(toCopy);
          chunk.notify();
        });

        res.on('end', () => {
          if (finished) return;
          if (chunk.written >= chunk.size) {
            cleanup();
            chunk.status = 'complete';
            chunk.notify();
            this.schedule();
          } else {
            failChunk(new Error(`Bloque incompleto (${chunk.written}/${chunk.size})`), false);
          }
        });

        res.on('error', (err) => {
          failChunk(err, false);
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Timeout descargando bloque desde AllDebrid'));
    });

    req.on('error', (err) => {
      failChunk(err, false);
    });

    req.end();
  }

  async pipeRangeToResponse(req, res) {
    this.touch();
    await this.ensureResolved();

    // Fallback to simple streaming if server does not support Range or file is tiny
    if (!this.supportsRange || this.totalSize < 2 * 1024 * 1024) {
      return this._passthrough(req, res);
    }

    const rangeHeader = req.headers.range;
    let start = 0;
    let end = this.totalSize - 1;
    let isPartial = false;

    if (rangeHeader) {
      const parsed = parseRangeHeader(rangeHeader, this.totalSize);
      if (!parsed) {
        res.writeHead(416, {
          'Content-Range': `bytes */${this.totalSize}`,
          'Access-Control-Allow-Origin': '*',
        });
        return res.end();
      }
      start = parsed.start;
      end = parsed.end;
      isPartial = true;
    }

    const contentLength = end - start + 1;
    const responseHeaders = {
      'Content-Type': this.contentType,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(contentLength),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
    };

    if (isPartial) {
      responseHeaders['Content-Range'] = `bytes ${start}-${end}/${this.totalSize}`;
      res.writeHead(206, responseHeaders);
    } else {
      res.writeHead(200, responseHeaders);
    }

    if (req.method === 'HEAD') {
      return res.end();
    }

    const clientAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        clientAbort.abort();
      }
    };
    req.on('close', onClose);
    res.on('close', onClose);

    const readerId = this.registerReader(start, end);
    let pos = start;

    try {
      while (pos <= end && !clientAbort.signal.aborted && !this.destroyed) {
        const chunkIdx = Math.floor(pos / this.chunkSize);
        const chunk = this.getOrCreateChunk(chunkIdx);
        chunk.lastAccess = Date.now();

        if (chunk.status === 'pending') {
          this.schedule();
        }

        const offsetInChunk = pos - chunk.start;
        const wantedEndInChunk = Math.min(chunk.size, end - chunk.start + 1);

        // Wait until at least 1 byte is available in this chunk
        while (
          chunk.written <= offsetInChunk &&
          chunk.status !== 'complete' &&
          chunk.status !== 'error' &&
          !clientAbort.signal.aborted &&
          !this.destroyed
        ) {
          if (chunk.status === 'pending') {
            this.schedule();
          }
          await chunk.waitForProgress(clientAbort.signal);
        }

        if (clientAbort.signal.aborted || this.destroyed) break;

        if (chunk.status === 'error') {
          throw chunk.error || new Error(`Error leyendo bloque ${chunkIdx}`);
        }

        const availableEnd = Math.min(chunk.written, wantedEndInChunk);
        if (availableEnd > offsetInChunk && chunk.buf) {
          const slice = chunk.buf.subarray(offsetInChunk, availableEnd);
          const canContinue = res.write(slice);
          const sentBytes = slice.length;
          pos += sentBytes;
          this.upMeter.add(sentBytes);
          this.engine.globalUpMeter.add(sentBytes);
          this.updateReaderPos(readerId, pos);

          if (!canContinue) {
            await waitForDrain(res, clientAbort.signal);
          }
        }
      }

      if (!res.writableEnded && !clientAbort.signal.aborted) {
        res.end();
      }
    } catch (err) {
      if (err && err.message !== 'Client aborted' && !clientAbort.signal.aborted) {
        console.error(`[Turbo] Error sirviendo "${this.title}":`, err.message);
      }
      if (!res.writableEnded) {
        res.destroy();
      }
    } finally {
      req.off('close', onClose);
      res.off('close', onClose);
      this.unregisterReader(readerId);
    }
  }

  _passthrough(req, res) {
    const parsed = new URL(this.resolvedUrl || this.upstreamUrl);
    const isHttps = parsed.protocol === 'https:';
    const mod = isHttps ? https : http;
    const headers = {
      'User-Agent': DEFAULT_UA,
      Accept: '*/*',
      ...this.customHeaders,
    };
    if (req.headers.range) headers.Range = req.headers.range;

    const upReq = mod.request(
      parsed,
      { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers },
      (upRes) => {
        const outHeaders = {
          'Content-Type': upRes.headers['content-type'] || this.contentType,
          'Access-Control-Allow-Origin': '*',
        };
        if (upRes.headers['content-length']) outHeaders['Content-Length'] = upRes.headers['content-length'];
        if (upRes.headers['content-range']) outHeaders['Content-Range'] = upRes.headers['content-range'];
        if (upRes.headers['accept-ranges']) outHeaders['Accept-Ranges'] = upRes.headers['accept-ranges'];
        res.writeHead(upRes.statusCode || 200, outHeaders);
        if (req.method === 'HEAD') {
          upRes.resume();
          return res.end();
        }
        upRes.pipe(res);
      }
    );

    upReq.on('error', (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'Content-Type': 'text/plain' });
      }
      res.end('Upstream error: ' + err.message);
    });
    req.on('close', () => upReq.destroy());
    upReq.end();
  }

  getStats() {
    let bufferedBytes = 0;
    let bufferedAheadBytes = 0;
    const curChunk = Math.floor(this.lastPlayPos / this.chunkSize);

    for (const ch of this.chunks.values()) {
      bufferedBytes += ch.written;
      if (ch.index >= curChunk) {
        const offset = ch.index === curChunk ? Math.max(0, this.lastPlayPos - ch.start) : 0;
        bufferedAheadBytes += Math.max(0, ch.written - offset);
      }
    }

    return {
      token: this.token,
      title: this.title,
      totalSize: this.totalSize || 0,
      playPos: this.lastPlayPos,
      progressPct: this.totalSize ? Number(((this.lastPlayPos / this.totalSize) * 100).toFixed(2)) : 0,
      activeReaders: this.activeReaders.size,
      activeConnections: this.activeDownloads.size,
      bufferedMB: Number((bufferedBytes / (1024 * 1024)).toFixed(1)),
      bufferedAheadMB: Number((bufferedAheadBytes / (1024 * 1024)).toFixed(1)),
      downMBps: Number((this.downMeter.getBytesPerSec() / (1024 * 1024)).toFixed(2)),
      downMbps: Number(((this.downMeter.getBytesPerSec() * 8) / 1e6).toFixed(1)),
      upMBps: Number((this.upMeter.getBytesPerSec() / (1024 * 1024)).toFixed(2)),
      upMbps: Number(((this.upMeter.getBytesPerSec() * 8) / 1e6).toFixed(1)),
      supportsRange: this.supportsRange,
    };
  }

  destroy() {
    this.destroyed = true;
    for (const ch of this.chunks.values()) {
      ch.reset();
    }
    this.chunks.clear();
    this.activeDownloads.clear();
    this.activeReaders.clear();
  }
}

class TurboEngine {
  constructor(getConfigFn) {
    this.getConfig = getConfigFn;
    this.sessions = new Map();
    this.globalDownMeter = new BandwidthMeter(2000);
    this.globalUpMeter = new BandwidthMeter(2000);

    this.httpAgent = new http.Agent({
      keepAlive: true,
      maxSockets: 64,
      maxFreeSockets: 32,
      keepAliveMsecs: 30000,
    });
    this.httpsAgent = new https.Agent({
      keepAlive: true,
      maxSockets: 64,
      maxFreeSockets: 32,
      keepAliveMsecs: 30000,
    });

    this._gcTimer = setInterval(() => this._gcIdleSessions(), 15000);
    if (this._gcTimer.unref) this._gcTimer.unref();
  }

  getOrCreateSession(token, meta) {
    let session = this.sessions.get(token);
    if (!session || session.destroyed) {
      session = new StreamSession(token, meta, this);
      this.sessions.set(token, session);
    }
    return session;
  }

  _gcIdleSessions() {
    const idleMs = this.getConfig().idleTimeoutSec * 1000;
    const now = Date.now();
    for (const [token, session] of this.sessions.entries()) {
      if (session.activeReaders.size === 0 && now - session.lastActivity > idleMs) {
        session.destroy();
        this.sessions.delete(token);
      }
    }
  }

  getStats() {
    const sessions = [];
    let totalActiveConns = 0;
    let totalBufferedMB = 0;

    for (const s of this.sessions.values()) {
      const st = s.getStats();
      sessions.push(st);
      totalActiveConns += st.activeConnections;
      totalBufferedMB += st.bufferedMB;
    }

    const downBps = this.globalDownMeter.getBytesPerSec();
    const upBps = this.globalUpMeter.getBytesPerSec();

    return {
      downMBps: Number((downBps / (1024 * 1024)).toFixed(2)),
      downMbps: Number(((downBps * 8) / 1e6).toFixed(1)),
      upMBps: Number((upBps / (1024 * 1024)).toFixed(2)),
      upMbps: Number(((upBps * 8) / 1e6).toFixed(1)),
      activeConnections: totalActiveConns,
      totalBufferedMB: Number(totalBufferedMB.toFixed(1)),
      totalDownloadedGB: Number((this.globalDownMeter.totalBytes / (1024 ** 3)).toFixed(3)),
      ramMB: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
      sessions,
    };
  }

  async runBenchmark(targetUrl, parallelConns = 12, sampleMB = 32) {
    // 1. Resolve redirects & verify size
    const probeSession = new StreamSession('bench_' + Date.now(), { upstreamUrl: targetUrl }, this);
    await probeSession.ensureResolved();
    const finalUrl = probeSession.resolvedUrl;
    const totalSize = probeSession.totalSize;
    const supportsRange = probeSession.supportsRange;
    probeSession.destroy();

    if (!supportsRange || !totalSize) {
      throw new Error('La URL no soporta HTTP Range (descarga multi-conexión)');
    }

    const testBytes = Math.min(totalSize, sampleMB * 1024 * 1024);

    // Measure 1 connection
    const single = await this._downloadRangeBench(finalUrl, 1, testBytes);
    // Measure N parallel connections
    const multi = await this._downloadRangeBench(finalUrl, parallelConns, testBytes);

    return {
      finalUrlHost: new URL(finalUrl).host,
      fileSizeMB: Number((totalSize / (1024 * 1024)).toFixed(1)),
      testedMB: Number((testBytes / (1024 * 1024)).toFixed(1)),
      single,
      multi,
      speedup: single.mbps > 0 ? Number((multi.mbps / single.mbps).toFixed(2)) : 0,
    };
  }

  async _downloadRangeBench(targetUrl, concurrency, totalBytes) {
    const parsed = new URL(targetUrl);
    const isHttps = parsed.protocol === 'https:';
    const mod = isHttps ? https : http;
    const agent = isHttps ? this.httpsAgent : this.httpAgent;

    const partSize = Math.ceil(totalBytes / concurrency);
    const startTime = Date.now();
    let downloaded = 0;

    const tasks = [];
    for (let i = 0; i < concurrency; i++) {
      const start = i * partSize;
      const end = Math.min(totalBytes - 1, start + partSize - 1);
      if (start > end) break;

      tasks.push(
        new Promise((resolve, reject) => {
          const req = mod.request(
            parsed,
            {
              method: 'GET',
              headers: {
                'User-Agent': DEFAULT_UA,
                Range: `bytes=${start}-${end}`,
              },
              agent,
              timeout: 30000,
            },
            (res) => {
              if (res.statusCode !== 206 && res.statusCode !== 200) {
                res.resume();
                return reject(new Error(`HTTP ${res.statusCode}`));
              }
              res.on('data', (d) => {
                downloaded += d.length;
              });
              res.on('end', resolve);
              res.on('error', reject);
            }
          );
          req.on('timeout', () => req.destroy(new Error('Timeout en benchmark')));
          req.on('error', reject);
          req.end();
        })
      );
    }

    await Promise.all(tasks);
    const elapsedSec = Math.max(0.05, (Date.now() - startTime) / 1000);
    const mBps = downloaded / (1024 * 1024) / elapsedSec;
    const mbps = (downloaded * 8) / 1e6 / elapsedSec;

    return {
      connections: concurrency,
      elapsedSec: Number(elapsedSec.toFixed(2)),
      mBps: Number(mBps.toFixed(2)),
      mbps: Number(mbps.toFixed(1)),
    };
  }

  destroy() {
    clearInterval(this._gcTimer);
    for (const s of this.sessions.values()) s.destroy();
    this.sessions.clear();
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
  }
}

function parseRangeHeader(rangeHeader, totalSize) {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!m) return null;
  let start;
  let end;

  if (m[1] === '' && m[2] === '') return null;
  if (m[1] === '') {
    // Suffix range: bytes=-500
    const suffix = parseInt(m[2], 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] === '' ? totalSize - 1 : parseInt(m[2], 10);
  }

  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start < 0 || start >= totalSize) return null;
  if (end >= totalSize) end = totalSize - 1;
  if (end < start) return null;
  return { start, end };
}

function cleanContentType(headerVal, urlStr) {
  if (headerVal) {
    const base = headerVal.split(';')[0].trim().toLowerCase();
    if (base && base !== 'application/octet-stream' && base !== 'binary/octet-stream') {
      return base;
    }
  }
  return guessMimeType(urlStr);
}

function waitForDrain(stream, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('Client aborted'));
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error('Client aborted'));
    };
    const onAbort = () => {
      cleanup();
      reject(new Error('Client aborted'));
    };
    const cleanup = () => {
      stream.off('drain', onDrain);
      stream.off('close', onClose);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    stream.once('drain', onDrain);
    stream.once('close', onClose);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

module.exports = {
  TurboEngine,
  StreamSession,
  parseRangeHeader,
  DEFAULT_UA,
};
