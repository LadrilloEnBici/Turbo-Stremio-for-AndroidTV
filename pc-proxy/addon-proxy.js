'use strict';

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const zlib = require('zlib');
const { URL } = require('url');
const { DEFAULT_UA } = require('./turbo-engine');
const { getEffectiveHost } = require('./config');

const TOKENS_PATH = path.join(__dirname, 'tokens.json');
const MAX_TOKENS = 4000;

class AddonProxy {
  constructor(getConfigFn) {
    this.getConfig = getConfigFn;
    this.tokens = new Map();
    this._saveTimer = null;
    this._manifestCache = { url: '', data: null, fetchedAt: 0 };

    this.httpAgent = new http.Agent({ keepAlive: true, maxSockets: 16 });
    this.httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });

    this._loadTokens();
  }

  _loadTokens() {
    try {
      if (fs.existsSync(TOKENS_PATH)) {
        const raw = JSON.parse(fs.readFileSync(TOKENS_PATH, 'utf8'));
        if (Array.isArray(raw)) {
          for (const [k, v] of raw) {
            if (k && v && v.upstreamUrl) this.tokens.set(k, v);
          }
        }
      }
    } catch (_) {}
  }

  _scheduleSaveTokens() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      try {
        const entries = Array.from(this.tokens.entries()).slice(-MAX_TOKENS);
        fs.writeFileSync(TOKENS_PATH, JSON.stringify(entries), 'utf8');
      } catch (_) {}
    }, 1500);
    if (this._saveTimer.unref) this._saveTimer.unref();
  }

  registerUrl(upstreamUrl, info = {}) {
    const token = crypto.createHash('sha256').update(upstreamUrl).digest('hex').slice(0, 16);
    const meta = {
      upstreamUrl,
      title: info.title || info.filename || 'Stream',
      filename: info.filename || extractFilename(upstreamUrl),
      headers: info.headers || {},
      createdAt: Date.now(),
    };
    // Refresh insertion order for LRU behavior
    this.tokens.delete(token);
    this.tokens.set(token, meta);
    while (this.tokens.size > MAX_TOKENS) {
      const oldestKey = this.tokens.keys().next().value;
      this.tokens.delete(oldestKey);
    }
    this._scheduleSaveTokens();
    return { token, meta };
  }

  getToken(token) {
    return this.tokens.get(token) || null;
  }

  invalidateManifestCache() {
    this._manifestCache = { url: '', data: null, fetchedAt: 0 };
  }

  getUpstreamBase() {
    const cfg = this.getConfig();
    if (!cfg.upstreamManifestUrl) return '';
    return cfg.upstreamManifestUrl.replace(/\/manifest\.json(\?.*)?$/i, '');
  }

  resolveStreamBaseUrl(reqHostHeader) {
    const cfg = this.getConfig();
    if (cfg.publicHost) {
      return `http://${cfg.publicHost}:${cfg.port}`;
    }
    if (reqHostHeader) {
      const hostOnly = reqHostHeader.split(':')[0].toLowerCase();
      if (hostOnly && hostOnly !== 'localhost' && hostOnly !== '127.0.0.1' && hostOnly !== '::1') {
        return `http://${reqHostHeader}`;
      }
    }
    return `http://${getEffectiveHost(cfg)}:${cfg.port}`;
  }

  async getManifest() {
    const cfg = this.getConfig();
    const base = this.getUpstreamBase();

    if (!base) {
      return {
        id: 'com.stremio.turbo.unconfigured',
        version: '1.0.0',
        name: '⚡ Stremio Turbo Proxy (Sin configurar)',
        description: `Abrí http://${getEffectiveHost(cfg)}:${cfg.port} en tu PC y pegá tu URL de Torrentio + AllDebrid.`,
        resources: ['stream'],
        types: ['movie', 'series'],
        catalogs: [],
      };
    }

    const manifestUrl = `${base}/manifest.json`;
    const now = Date.now();
    let upstream;

    if (
      this._manifestCache.url === manifestUrl &&
      this._manifestCache.data &&
      now - this._manifestCache.fetchedAt < 5 * 60 * 1000
    ) {
      upstream = this._manifestCache.data;
    } else {
      upstream = await this.fetchJson(manifestUrl);
      this._manifestCache = { url: manifestUrl, data: upstream, fetchedAt: now };
    }

    const cloned = JSON.parse(JSON.stringify(upstream));
    cloned.id = `com.stremio.turbo.${cloned.id || 'torrentio'}`;
    cloned.name = `⚡ Turbo ${cloned.name || 'Torrentio'}`;
    cloned.description = `Proxy multi-conexión LAN (${cfg.connections} hilos, ${cfg.bufferSizeMB} MB RAM) — ${cloned.description || cloned.name}`;
    if (cloned.behaviorHints) {
      delete cloned.behaviorHints.configurable;
      delete cloned.behaviorHints.configurationRequired;
    }
    return cloned;
  }

  async proxyAddonRequest(reqUrlPath, reqHostHeader) {
    const base = this.getUpstreamBase();
    if (!base) {
      return { streams: [] };
    }

    const targetUrl = `${base}${reqUrlPath}`;
    const data = await this.fetchJson(targetUrl);

    if (reqUrlPath.startsWith('/stream/') && data && Array.isArray(data.streams)) {
      const publicBase = this.resolveStreamBaseUrl(reqHostHeader);
      data.streams = data.streams.map((stream) => this._rewriteStream(stream, publicBase));
    }

    return data;
  }

  _rewriteStream(stream, publicBase) {
    if (!stream || typeof stream.url !== 'string' || !/^https?:\/\//i.test(stream.url)) {
      return stream;
    }

    const cloned = { ...stream };
    const filename =
      (stream.behaviorHints && stream.behaviorHints.filename) ||
      extractFilename(stream.url) ||
      'video.mkv';

    const titleLine = (stream.title || stream.description || filename).split('\n')[0].trim();
    const proxyHeaders =
      stream.behaviorHints &&
      stream.behaviorHints.proxyHeaders &&
      stream.behaviorHints.proxyHeaders.request
        ? stream.behaviorHints.proxyHeaders.request
        : {};

    const { token } = this.registerUrl(stream.url, {
      title: titleLine,
      filename,
      headers: proxyHeaders,
    });

    const safeName = sanitizeFilenameForUrl(filename);
    cloned.url = `${publicBase}/turbo/${token}/${encodeURIComponent(safeName)}`;

    if (cloned.name && !cloned.name.startsWith('⚡')) {
      cloned.name = `⚡ ${cloned.name}`;
    } else if (!cloned.name) {
      cloned.name = '⚡ Turbo';
    }

    if (cloned.behaviorHints) {
      cloned.behaviorHints = { ...cloned.behaviorHints };
      // Let Android TV ExoPlayer stream directly from our LAN HTTP server
      // without going through Stremio's slow internal proxy
      delete cloned.behaviorHints.notWebReady;
      delete cloned.behaviorHints.proxyHeaders;
    }

    return cloned;
  }

  fetchJson(targetUrl, redirectsLeft = 5) {
    return new Promise((resolve, reject) => {
      const parsed = new URL(targetUrl);
      const isHttps = parsed.protocol === 'https:';
      const mod = isHttps ? https : http;
      const agent = isHttps ? this.httpsAgent : this.httpAgent;

      const req = mod.request(
        parsed,
        {
          method: 'GET',
          headers: {
            'User-Agent': DEFAULT_UA,
            Accept: 'application/json, */*',
            'Accept-Encoding': 'gzip, deflate, br',
          },
          agent,
          timeout: 20000,
        },
        (res) => {
          const status = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectsLeft > 0) {
            res.resume();
            const nextUrl = new URL(res.headers.location, targetUrl).toString();
            return resolve(this.fetchJson(nextUrl, redirectsLeft - 1));
          }

          let stream = res;
          const enc = (res.headers['content-encoding'] || '').toLowerCase();
          if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
          else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
          else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());

          const chunks = [];
          stream.on('data', (c) => chunks.push(c));
          stream.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            if (status < 200 || status >= 300) {
              return reject(new Error(`Upstream HTTP ${status}: ${body.slice(0, 200)}`));
            }
            try {
              resolve(JSON.parse(body));
            } catch (err) {
              reject(new Error(`JSON inválido desde upstream: ${err.message}`));
            }
          });
          stream.on('error', reject);
        }
      );

      req.on('timeout', () => req.destroy(new Error('Timeout consultando Torrentio')));
      req.on('error', reject);
      req.end();
    });
  }

  destroy() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this.httpAgent.destroy();
    this.httpsAgent.destroy();
  }
}

function extractFilename(urlStr) {
  try {
    const pathname = new URL(urlStr).pathname;
    const last = decodeURIComponent(pathname.split('/').pop() || '');
    if (last && last.includes('.')) return last;
  } catch (_) {}
  return 'video.mkv';
}

function sanitizeFilenameForUrl(name) {
  const cleaned = String(name || 'video.mkv')
    .replace(/[\\/:*?"<>|#%]/g, '_')
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 140) : 'video.mkv';
}

module.exports = {
  AddonProxy,
};
