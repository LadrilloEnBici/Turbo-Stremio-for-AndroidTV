'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { URL } = require('url');
const {
  loadConfig,
  saveConfig,
  getLanIPs,
  getEffectiveHost,
} = require('./config');
const { TurboEngine } = require('./turbo-engine');
const { AddonProxy } = require('./addon-proxy');
const {
  detectFromLocalStremio,
  loginStremio,
  fetchAddonsByAuthKey,
  installTurboAddonToAccount,
  detectDebridInfo,
  maskSensitiveUrl,
} = require('./stremio-detector');

const DASHBOARD_PATH = path.join(__dirname, 'dashboard.html');

function createAppServer(initialConfig) {
  let config = initialConfig || loadConfig();
  const getConfig = () => config;

  const engine = new TurboEngine(getConfig);
  const addonProxy = new AddonProxy(getConfig);

  // In-memory Stremio session state (never persisted to disk)
  let stremioAuth = { key: '', email: '' };
  let detectedAddons = [];
  let autoConfiguredName = '';

  async function runAutoDetect(autoApplyIfEmpty = false) {
    const res = await detectFromLocalStremio();
    if (res.authKey) {
      stremioAuth = { key: res.authKey, email: res.authEmail || '' };
    }
    detectedAddons = res.addons;

    if (autoApplyIfEmpty && !config.upstreamManifestUrl && detectedAddons.length > 0) {
      const best = detectedAddons.find((a) => a.debrid) || detectedAddons[0];
      if (best && best.transportUrl) {
        config = saveConfig({ ...config, upstreamManifestUrl: best.transportUrl });
        addonProxy.invalidateManifestCache();
        autoConfiguredName = best.name + (best.debrid ? ` (${best.debrid.label})` : '');
      }
    }
    return res;
  }

  function formatPublicAddons(list) {
    return list.map((a, idx) => ({
      index: idx,
      name: a.name,
      version: a.version,
      maskedUrl: a.maskedUrl,
      debrid: a.debrid,
      source: a.source,
      isCurrent: Boolean(config.upstreamManifestUrl && a.transportUrl === config.upstreamManifestUrl),
    }));
  }

  const server = http.createServer(async (req, res) => {
    // CORS & Private Network Access headers for Stremio Web / Desktop / Android TV
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range, Authorization');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    try {
      // 1. Dashboard UI
      if (pathname === '/' || pathname === '/index.html') {
        const html = fs.readFileSync(DASHBOARD_PATH, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(html);
      }

      // 2. REST API for Dashboard
      if (pathname === '/api/config' && req.method === 'GET') {
        const effectiveHost = getEffectiveHost(config);
        const debrid = config.upstreamManifestUrl ? detectDebridInfo(config.upstreamManifestUrl) : null;
        return sendJson(res, 200, {
          config,
          maskedUpstreamUrl: config.upstreamManifestUrl ? maskSensitiveUrl(config.upstreamManifestUrl) : '',
          detectedDebrid: debrid ? { key: debrid.key, label: debrid.label } : null,
          autoConfiguredName,
          stremioAuthConnected: Boolean(stremioAuth.key),
          stremioAuthEmail: stremioAuth.email,
          effectiveHost,
          lanIPs: getLanIPs(),
          manifestUrl: `http://${effectiveHost}:${config.port}/manifest.json`,
          stremioDeepLink: `stremio://${effectiveHost}:${config.port}/manifest.json`,
        });
      }

      if (pathname === '/api/stremio/detect' && req.method === 'GET') {
        const autoApply = parsedUrl.searchParams.get('autoApply') === '1';
        const resDetect = await runAutoDetect(autoApply);
        const effectiveHost = getEffectiveHost(config);
        return sendJson(res, 200, {
          ok: true,
          scannedFiles: resDetect.scannedFiles,
          authDetected: Boolean(stremioAuth.key),
          authEmail: stremioAuth.email,
          autoConfiguredName,
          configured: Boolean(config.upstreamManifestUrl),
          maskedUpstreamUrl: config.upstreamManifestUrl ? maskSensitiveUrl(config.upstreamManifestUrl) : '',
          addons: formatPublicAddons(detectedAddons),
          manifestUrl: `http://${effectiveHost}:${config.port}/manifest.json`,
        });
      }

      if (pathname === '/api/stremio/login' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.email || !body.password) {
          return sendJson(res, 400, { ok: false, error: 'Ingresá tu email y contraseña de Stremio.' });
        }
        const auth = await loginStremio(body.email, body.password);
        stremioAuth = { key: auth.authKey, email: auth.email };
        const { addons } = await fetchAddonsByAuthKey(auth.authKey);
        detectedAddons = addons;
        return sendJson(res, 200, {
          ok: true,
          authDetected: true,
          authEmail: stremioAuth.email,
          addons: formatPublicAddons(detectedAddons),
        });
      }

      if (pathname === '/api/stremio/select' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const idx = parseInt(body.index, 10);
        if (!Number.isFinite(idx) || !detectedAddons[idx]) {
          return sendJson(res, 400, { ok: false, error: 'Addon seleccionado inválido. Volvé a escanear.' });
        }
        const chosen = detectedAddons[idx];
        config = saveConfig({ ...config, upstreamManifestUrl: chosen.transportUrl });
        addonProxy.invalidateManifestCache();
        autoConfiguredName = chosen.name + (chosen.debrid ? ` (${chosen.debrid.label})` : '');
        const effectiveHost = getEffectiveHost(config);
        return sendJson(res, 200, {
          ok: true,
          selected: formatPublicAddons([chosen])[0],
          maskedUpstreamUrl: chosen.maskedUrl,
          manifestUrl: `http://${effectiveHost}:${config.port}/manifest.json`,
          stremioDeepLink: `stremio://${effectiveHost}:${config.port}/manifest.json`,
        });
      }

      if (pathname === '/api/stremio/sync-install' && req.method === 'POST') {
        if (!stremioAuth.key) {
          return sendJson(res, 400, {
            ok: false,
            error: 'No hay sesión de Stremio detectada. Tocá "Detectar de Stremio" o iniciá sesión con tu cuenta primero.',
          });
        }
        if (!config.upstreamManifestUrl) {
          return sendJson(res, 400, {
            ok: false,
            error: 'Elegí primero tu addon de Torrentio + AllDebrid antes de sincronizar.',
          });
        }
        const effectiveHost = getEffectiveHost(config);
        const transportUrl = `http://${effectiveHost}:${config.port}/manifest.json`;
        const manifest = await addonProxy.getManifest();
        const syncRes = await installTurboAddonToAccount(stremioAuth.key, transportUrl, manifest);
        return sendJson(res, 200, {
          ok: true,
          transportUrl,
          addonName: manifest.name,
          totalAddons: syncRes.totalAddons,
        });
      }

      if (pathname === '/api/config' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const oldPort = config.port;
        config = saveConfig({ ...config, ...body });
        addonProxy.invalidateManifestCache();
        const effectiveHost = getEffectiveHost(config);
        return sendJson(res, 200, {
          ok: true,
          restartRequired: config.port !== oldPort,
          config,
          effectiveHost,
          manifestUrl: `http://${effectiveHost}:${config.port}/manifest.json`,
          stremioDeepLink: `stremio://${effectiveHost}:${config.port}/manifest.json`,
        });
      }

      if (pathname === '/api/stats' && req.method === 'GET') {
        return sendJson(res, 200, {
          uptimeSec: Math.floor(process.uptime()),
          configured: Boolean(config.upstreamManifestUrl),
          connectionsLimit: config.connections,
          bufferSizeMB: config.bufferSizeMB,
          chunkSizeMB: config.chunkSizeMB,
          ...engine.getStats(),
        });
      }

      if (pathname === '/api/test-manifest' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const testUrl = body.url || config.upstreamManifestUrl;
        if (!testUrl) {
          return sendJson(res, 400, { ok: false, error: 'Pegá primero la URL del manifest de Torrentio.' });
        }
        const normalized = testUrl.replace(/^stremio:\/\//i, 'https://');
        const manifest = await addonProxy.fetchJson(normalized);
        return sendJson(res, 200, {
          ok: true,
          id: manifest.id,
          name: manifest.name,
          version: manifest.version,
          description: manifest.description,
        });
      }

      if (pathname === '/api/benchmark' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const testUrl = (body.url || '').trim();
        if (!testUrl || !/^https?:\/\//i.test(testUrl)) {
          return sendJson(res, 400, { ok: false, error: 'Ingresá un enlace HTTP/HTTPS directo de AllDebrid.' });
        }
        const conns = Math.max(2, Math.min(32, parseInt(body.connections, 10) || config.connections));
        const sampleMB = Math.max(8, Math.min(128, parseInt(body.sampleMB, 10) || 32));
        const result = await engine.runBenchmark(testUrl, conns, sampleMB);
        return sendJson(res, 200, { ok: true, result });
      }

      // 3. Stremio Addon Protocol Endpoints
      if (pathname === '/manifest.json') {
        const manifest = await addonProxy.getManifest();
        return sendJson(res, 200, manifest);
      }

      if (
        pathname.startsWith('/stream/') ||
        pathname.startsWith('/catalog/') ||
        pathname.startsWith('/meta/') ||
        pathname.startsWith('/subtitles/')
      ) {
        const data = await addonProxy.proxyAddonRequest(req.url, req.headers.host);
        return sendJson(res, 200, data);
      }

      // 4. Turbo Multi-Connection Stream Endpoint
      if (pathname.startsWith('/turbo/')) {
        const parts = pathname.split('/').filter(Boolean); // ['turbo', token, filename?]
        const token = parts[1];
        if (!token) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          return res.end('Missing stream token');
        }

        const meta = addonProxy.getToken(token);
        if (!meta) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          return res.end('Stream token not found. Volvé atrás en Stremio y recargá la lista de streams.');
        }

        const session = engine.getOrCreateSession(token, meta);
        return await session.pipeRangeToResponse(req, res);
      }

      // 5. Health check
      if (pathname === '/health') {
        return sendJson(res, 200, { ok: true, service: 'stremio-turbo-proxy' });
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    } catch (err) {
      console.error(`[Server] Error en ${req.method} ${pathname}:`, err.message);
      if (!res.headersSent) {
        sendJson(res, 502, { ok: false, error: err.message });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Disable default Node timeouts that could kill long 3-hour movie streams
  server.requestTimeout = 0;
  server.headersTimeout = 60000;
  server.keepAliveTimeout = 65000;

  return {
    server,
    engine,
    addonProxy,
    getConfig,
    runAutoDetect,
    setConfig: (c) => {
      config = c;
    },
  };
}

function sendJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-cache',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > 1024 * 1024) {
        req.destroy();
        return reject(new Error('Body demasiado grande'));
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

if (require.main === module) {
  const cfg = loadConfig();
  const app = createAppServer(cfg);

  app.server.listen(cfg.port, '0.0.0.0', () => {
    const host = getEffectiveHost(cfg);
    console.log('');
    console.log('==============================================================');
    console.log('  STREMIO TURBO PROXY - Acelerador Multi-Conexion AllDebrid');
    console.log('==============================================================');
    console.log(`  Panel Web (PC):       http://localhost:${cfg.port}`);
    console.log(`  URL Addon (LAN/TV):   http://${host}:${cfg.port}/manifest.json`);
    console.log(`  Conexiones paralelas: ${cfg.connections} | Buffer RAM: ${cfg.bufferSizeMB} MB`);
    console.log('==============================================================');
    console.log('  Manten esta ventana abierta mientras miras en Android TV.');
    console.log('');

    // Auto-detect Stremio + AllDebrid on startup if not yet configured
    app.runAutoDetect(true).then((res) => {
      if (res.addons.length > 0) {
        const top = res.addons[0];
        console.log(`  [Auto-Detect] Detectado desde Stremio: ${top.name}${top.debrid ? ' (' + top.debrid.label + ')' : ''}`);
      }
      if (res.authDetected) {
        console.log(`  [Auto-Detect] Cuenta Stremio lista para sincronizar al TV${res.authEmail ? ' (' + res.authEmail + ')' : ''}`);
      }
    }).catch(() => {});
  });

  const shutdown = () => {
    console.log('\nCerrando Stremio Turbo Proxy...');
    app.engine.destroy();
    app.addonProxy.destroy();
    app.server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  createAppServer,
};
