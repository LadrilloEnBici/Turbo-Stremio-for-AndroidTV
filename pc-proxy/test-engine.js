'use strict';

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const { createAppServer } = require('./server');
const { sanitizeConfig } = require('./config');
const {
  snappyUncompress,
  scanBufferForStremioData,
  detectDebridInfo,
  maskSensitiveUrl,
} = require('./stremio-detector');

const FILE_SIZE = 16 * 1024 * 1024; // 16 MB test video
const PER_CONN_CAP_BYTES_PER_SEC = 2 * 1024 * 1024; // 2 MB/s per single connection

function makeDeterministicBuffer(size) {
  const buf = Buffer.allocUnsafe(size);
  let x = 0x12345678;
  for (let i = 0; i < size; i += 4) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    buf.writeInt32LE(x | 0, i);
  }
  return buf;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function httpRequest(urlStr, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(urlStr, opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function runTests() {
  console.log('Generando archivo de prueba de 16 MB...');
  const payload = makeDeterministicBuffer(FILE_SIZE);
  const fullHash = sha256(payload);

  let resolveHits = 0;

  // Mock Torrentio + throttled AllDebrid CDN server
  const mockServer = http.createServer((req, res) => {
    if (req.url === '/manifest.json') {
      const m = {
        id: 'com.stremio.torrentio.addon',
        version: '0.0.15',
        name: 'Torrentio AD',
        description: 'Mock Torrentio + AllDebrid',
        resources: ['stream'],
        types: ['movie', 'series'],
        catalogs: [],
        behaviorHints: { configurable: true },
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(m));
    }

    if (req.url.startsWith('/stream/movie/tt0133093.json')) {
      const host = req.headers.host;
      const body = {
        streams: [
          {
            name: '[AD+] Torrentio\n4k HDR',
            title: 'The.Matrix.1999.2160p.REMUX.mkv\n👤 120 💾 62.4 GB',
            url: `http://${host}/resolve/alldebrid/FAKEKEY/abc123/0/The.Matrix.1999.2160p.REMUX.mkv`,
            behaviorHints: {
              filename: 'The.Matrix.1999.2160p.REMUX.mkv',
              notWebReady: true,
            },
          },
        ],
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(body));
    }

    if (req.url.startsWith('/resolve/alldebrid/')) {
      resolveHits++;
      res.writeHead(302, {
        Location: `http://${req.headers.host}/cdn/matrix.mkv`,
      });
      return res.end();
    }

    if (req.url === '/cdn/matrix.mkv') {
      let start = 0;
      let end = FILE_SIZE - 1;
      let status = 200;
      const headers = {
        'Content-Type': 'video/x-matroska',
        'Accept-Ranges': 'bytes',
      };

      if (req.headers.range) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range);
        if (m) {
          start = parseInt(m[1], 10);
          end = m[2] ? Math.min(FILE_SIZE - 1, parseInt(m[2], 10)) : FILE_SIZE - 1;
          status = 206;
          headers['Content-Range'] = `bytes ${start}-${end}/${FILE_SIZE}`;
        }
      }

      const len = end - start + 1;
      headers['Content-Length'] = String(len);
      res.writeHead(status, headers);
      if (req.method === 'HEAD') return res.end();

      // Throttle this single connection to ~2 MB/s (64 KB every ~31ms)
      const sliceSize = 64 * 1024;
      const intervalMs = Math.max(10, Math.round((sliceSize / PER_CONN_CAP_BYTES_PER_SEC) * 1000));
      let offset = start;
      let closed = false;

      req.on('close', () => {
        closed = true;
      });

      const pump = () => {
        if (closed || res.writableEnded) return;
        const chunkEnd = Math.min(end + 1, offset + sliceSize);
        const piece = payload.subarray(offset, chunkEnd);
        offset = chunkEnd;
        res.write(piece);
        if (offset > end) {
          res.end();
        } else {
          setTimeout(pump, intervalMs);
        }
      };
      pump();
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
  const mockPort = mockServer.address().port;
  const mockManifestUrl = `http://127.0.0.1:${mockPort}/manifest.json`;

  const cfg = sanitizeConfig({
    port: 0,
    publicHost: '127.0.0.1',
    upstreamManifestUrl: mockManifestUrl,
    connections: 8,
    chunkSizeMB: 1,
    bufferSizeMB: 32,
  });

  const app = createAppServer(cfg);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const proxyPort = app.server.address().port;
  // Update port in config so generated stream URLs match ephemeral port
  app.setConfig({ ...cfg, port: proxyPort });
  const proxyBase = `http://127.0.0.1:${proxyPort}`;

  try {
    // 1. Test manifest rewriting
    const mRes = await httpRequest(`${proxyBase}/manifest.json`);
    assert.strictEqual(mRes.status, 200);
    const manifest = JSON.parse(mRes.body.toString('utf8'));
    assert(manifest.id.startsWith('com.stremio.turbo.'), 'Manifest ID should be prefixed');
    assert(manifest.name.includes('⚡'), 'Manifest name should have ⚡');
    assert(!manifest.behaviorHints || !manifest.behaviorHints.configurable, 'configurable should be stripped');
    console.log('[OK] 1. Manifest reescrito correctamente:', manifest.name);

    // 2. Test stream list rewriting
    const sRes = await httpRequest(`${proxyBase}/stream/movie/tt0133093.json`);
    assert.strictEqual(sRes.status, 200);
    const streamData = JSON.parse(sRes.body.toString('utf8'));
    assert.strictEqual(streamData.streams.length, 1);
    const st = streamData.streams[0];
    assert(st.name.startsWith('⚡'), 'Stream name should start with ⚡');
    assert(st.url.startsWith(`${proxyBase}/turbo/`), `Unexpected stream url: ${st.url}`);
    assert(!st.behaviorHints.notWebReady, 'notWebReady should be removed');
    console.log('[OK] 2. Stream URL reescrita:', st.url);

    // 3. Test ExoPlayer-style HEAD + End-of-file probe + single resolve check
    const headRes = await httpRequest(st.url, { method: 'HEAD' });
    assert.strictEqual(headRes.status, 200);
    assert.strictEqual(parseInt(headRes.headers['content-length'], 10), FILE_SIZE);
    assert.strictEqual(headRes.headers['accept-ranges'], 'bytes');

    const tailStart = FILE_SIZE - 65536;
    const tailRes = await httpRequest(st.url, {
      method: 'GET',
      headers: { Range: `bytes=${tailStart}-${FILE_SIZE - 1}` },
    });
    assert.strictEqual(tailRes.status, 206);
    assert.strictEqual(tailRes.body.length, 65536);
    assert.strictEqual(sha256(tailRes.body), sha256(payload.subarray(tailStart)));
    console.log('[OK] 3. HEAD + Range final de archivo (cues/moov) verificado byte a byte');

    // 4. Measure full 16 MB stream through Turbo Proxy (8 parallel connections)
    const t0 = Date.now();
    const fullRes = await httpRequest(st.url, {
      method: 'GET',
      headers: { Range: 'bytes=0-' },
    });
    const turboSec = (Date.now() - t0) / 1000;
    const turboMBps = (FILE_SIZE / (1024 * 1024)) / turboSec;

    assert.strictEqual(fullRes.status, 206);
    assert.strictEqual(fullRes.body.length, FILE_SIZE);
    assert.strictEqual(sha256(fullRes.body), fullHash, 'SHA-256 mismatch on full stream!');
    assert.strictEqual(resolveHits, 1, `Expected Torrentio /resolve/ to be hit ONCE, got ${resolveHits}`);
    console.log(
      `[OK] 4. Stream completo 16 MB íntegro (SHA-256 OK) en ${turboSec.toFixed(2)}s = ${turboMBps.toFixed(2)} MB/s (vs tope 2.00 MB/s por conexión) | resolveHits=${resolveHits}`
    );
    assert(turboMBps > 6.0, `Expected Turbo speedup > 6 MB/s, got ${turboMBps.toFixed(2)} MB/s`);

    // 5. Test mid-file seek across chunk boundaries
    const seekStart = 5 * 1024 * 1024 + 12345;
    const seekEnd = 8 * 1024 * 1024 + 54321;
    const seekRes = await httpRequest(st.url, {
      method: 'GET',
      headers: { Range: `bytes=${seekStart}-${seekEnd}` },
    });
    assert.strictEqual(seekRes.status, 206);
    assert.strictEqual(seekRes.body.length, seekEnd - seekStart + 1);
    assert.strictEqual(sha256(seekRes.body), sha256(payload.subarray(seekStart, seekEnd + 1)));
    console.log('[OK] 5. Seek arbitrario entre bloques verificado byte a byte');

    // 6. Test benchmark API
    const benchRes = await httpRequest(`${proxyBase}/api/benchmark`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `http://127.0.0.1:${mockPort}/cdn/matrix.mkv`,
        connections: 8,
        sampleMB: 8,
      }),
    });
    assert.strictEqual(benchRes.status, 200);
    const benchJson = JSON.parse(benchRes.body.toString('utf8'));
    assert(benchJson.ok, 'Benchmark should succeed');
    assert(benchJson.result.speedup >= 3.0, `Expected benchmark speedup >= 3x, got ${benchJson.result.speedup}x`);
    console.log(
      `[OK] 6. Benchmark API OK: 1 hilo=${benchJson.result.single.mBps} MB/s vs 8 hilos=${benchJson.result.multi.mBps} MB/s (${benchJson.result.speedup}x)`
    );

    // 7. Test Stremio detector (Snappy decompression + UTF-8/UTF-16LE scan + masking)
    // Snappy stream for "ABCDABCDABCD" (len=12: 4-byte literal "ABCD", copy1 len=8 offset=4)
    const snappyInput = Buffer.from([12, (3 << 2) | 0, 65, 66, 67, 68, ((4 << 2) | 1), 4]);
    const uncompressed = snappyUncompress(snappyInput);
    assert.strictEqual(uncompressed.toString('utf8'), 'ABCDABCDABCD', 'Snappy decompression mismatch');

    const fakeLevelDbLog = Buffer.concat([
      Buffer.from(
        '\x00\x01{"auth":{"key":"FAKE_STREMIO_AUTH_KEY_1234567890","user":{"email":"usuario@test.com"}}}',
        'utf8'
      ),
      Buffer.from(
        'https://torrentio.strem.fun/providers=yts|alldebrid=SUPERSECRETKEY999/manifest.json',
        'utf16le'
      ),
    ]);
    const scanOut = { authKeys: [], urls: new Set() };
    scanBufferForStremioData(fakeLevelDbLog, '.log', scanOut);
    assert.strictEqual(scanOut.authKeys.length, 1);
    assert.strictEqual(scanOut.authKeys[0].key, 'FAKE_STREMIO_AUTH_KEY_1234567890');
    assert.strictEqual(scanOut.authKeys[0].email, 'usuario@test.com');
    const foundUrl = Array.from(scanOut.urls)[0];
    assert(foundUrl && foundUrl.includes('alldebrid=SUPERSECRETKEY999'), 'Should extract UTF-16LE Torrentio URL');
    const debrid = detectDebridInfo(foundUrl);
    assert(debrid && debrid.key === 'alldebrid', 'Should detect AllDebrid');
    const masked = maskSensitiveUrl(foundUrl);
    assert(!masked.includes('SUPERSECRETKEY999') && masked.includes('alldebrid=SUP•••999'), `Masking failed: ${masked}`);
    console.log('[OK] 7. Stremio Detector OK (Snappy + UTF-16LE + AuthKey + AllDebrid + Masking):', masked);

    console.log('\n=== TODOS LOS TESTS PASARON CON EXITO ===');
  } finally {
    app.engine.destroy();
    app.addonProxy.destroy();
    app.server.close();
    mockServer.close();
  }
}

runTests().catch((err) => {
  console.error('\n[FALLO EL TEST]:', err);
  process.exit(1);
});
