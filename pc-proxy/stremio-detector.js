'use strict';

const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');

const STREMIO_API_BASE = 'https://api.strem.io/api';
const LEVELDB_MAGIC_LO = 0x8b80fb57;
const LEVELDB_MAGIC_HI = 0xdb477524;

// Minimal pure-JS Snappy decompressor for Chromium/QtWebEngine LevelDB .ldb blocks
function snappyUncompress(src) {
  let pos = 0;
  const len = src.length;

  // Read uncompressed length varint
  let targetLen = 0;
  let shift = 0;
  while (pos < len) {
    const b = src[pos++];
    targetLen |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
    if (shift > 28) throw new Error('Invalid snappy varint');
  }
  if (targetLen < 0 || targetLen > 32 * 1024 * 1024) {
    throw new Error('Snappy output too large');
  }

  const out = Buffer.allocUnsafe(targetLen);
  let outPos = 0;

  while (pos < len) {
    const tag = src[pos++];
    const type = tag & 0x03;

    if (type === 0) {
      // Literal
      let litLen = (tag >>> 2) + 1;
      if (litLen > 60) {
        const extraBytes = litLen - 60;
        if (pos + extraBytes > len) throw new Error('Snappy literal overflow');
        litLen = 0;
        for (let i = 0; i < extraBytes; i++) {
          litLen |= src[pos++] << (8 * i);
        }
        litLen += 1;
      }
      if (pos + litLen > len || outPos + litLen > targetLen) {
        throw new Error('Snappy literal bounds error');
      }
      src.copy(out, outPos, pos, pos + litLen);
      pos += litLen;
      outPos += litLen;
    } else {
      let copyLen = 0;
      let offset = 0;
      if (type === 1) {
        copyLen = ((tag >>> 2) & 0x07) + 4;
        if (pos >= len) throw new Error('Snappy copy1 overflow');
        offset = ((tag & 0xe0) << 3) | src[pos++];
      } else if (type === 2) {
        copyLen = (tag >>> 2) + 1;
        if (pos + 2 > len) throw new Error('Snappy copy2 overflow');
        offset = src[pos] | (src[pos + 1] << 8);
        pos += 2;
      } else {
        copyLen = (tag >>> 2) + 1;
        if (pos + 4 > len) throw new Error('Snappy copy4 overflow');
        offset = src.readUInt32LE(pos);
        pos += 4;
      }

      if (offset <= 0 || offset > outPos || outPos + copyLen > targetLen) {
        throw new Error('Snappy copy bounds error');
      }
      for (let i = 0; i < copyLen; i++) {
        out[outPos] = out[outPos - offset];
        outPos++;
      }
    }
  }

  return out.subarray(0, outPos);
}

function readVarint64(buf, offset) {
  let val = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length && shift < 49) {
    const b = buf[pos++];
    val += (b & 0x7f) * Math.pow(2, shift);
    if ((b & 0x80) === 0) return { val, next: pos };
    shift += 7;
  }
  return null;
}

// Extracts uncompressed text chunks from LevelDB .ldb SSTable blocks
function extractLdbBlocks(fileBuf) {
  const blocks = [];
  if (fileBuf.length < 48) return blocks;

  const footerStart = fileBuf.length - 48;
  const magicLo = fileBuf.readUInt32LE(fileBuf.length - 8);
  const magicHi = fileBuf.readUInt32LE(fileBuf.length - 4);
  if (magicLo !== LEVELDB_MAGIC_LO || magicHi !== LEVELDB_MAGIC_HI) {
    return blocks;
  }

  // Footer: metaindex BlockHandle, index BlockHandle
  const metaOff = readVarint64(fileBuf, footerStart);
  if (!metaOff) return blocks;
  const metaSize = readVarint64(fileBuf, metaOff.next);
  if (!metaSize) return blocks;
  const idxOff = readVarint64(fileBuf, metaSize.next);
  if (!idxOff) return blocks;
  const idxSize = readVarint64(fileBuf, idxOff.next);
  if (!idxSize) return blocks;

  const readBlock = (off, size) => {
    if (off < 0 || size <= 0 || off + size + 5 > fileBuf.length) return null;
    const raw = fileBuf.subarray(off, off + size);
    const compType = fileBuf[off + size];
    if (compType === 0) return raw;
    if (compType === 1) {
      try {
        return snappyUncompress(raw);
      } catch (_) {
        return null;
      }
    }
    return null;
  };

  const indexBlock = readBlock(idxOff.val, idxSize.val);
  if (!indexBlock || indexBlock.length < 4) return blocks;

  const numRestarts = indexBlock.readUInt32LE(indexBlock.length - 4);
  const entriesLimit = indexBlock.length - 4 - numRestarts * 4;
  if (entriesLimit <= 0) return blocks;

  let pos = 0;
  const seenOffsets = new Set();
  while (pos < entriesLimit) {
    const shared = readVarint64(indexBlock, pos);
    if (!shared) break;
    const nonShared = readVarint64(indexBlock, shared.next);
    if (!nonShared) break;
    const valLen = readVarint64(indexBlock, nonShared.next);
    if (!valLen) break;

    const valStart = valLen.next + nonShared.val;
    const valEnd = valStart + valLen.val;
    if (valEnd > entriesLimit) break;

    const handleBuf = indexBlock.subarray(valStart, valEnd);
    const dOff = readVarint64(handleBuf, 0);
    const dSize = dOff ? readVarint64(handleBuf, dOff.next) : null;
    if (dOff && dSize && !seenOffsets.has(dOff.val)) {
      seenOffsets.add(dOff.val);
      const dataBlock = readBlock(dOff.val, dSize.val);
      if (dataBlock) blocks.push(dataBlock);
    }
    pos = valEnd;
  }

  return blocks;
}

function getStremioSearchRoots() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

  return [
    path.join(appData, 'stremio', 'Local Storage', 'leveldb'),
    path.join(appData, 'stremio'),
    path.join(localAppData, 'Smart Code ltd', 'Stremio', 'QtWebEngine', 'Default', 'Local Storage', 'leveldb'),
    path.join(localAppData, 'Smart Code ltd', 'Stremio'),
    path.join(localAppData, 'StremioService', 'stremio-shell-ng.exe', 'EBWebView', 'Default', 'Local Storage', 'leveldb'),
    path.join(localAppData, 'StremioService'),
    path.join(localAppData, 'Stremio', 'Local Storage', 'leveldb'),
    path.join(localAppData, 'Stremio'),
    path.join(localAppData, 'Programs', 'LNV', 'Stremio-4'),
  ];
}

function collectCandidateFiles(roots) {
  const files = [];
  const seen = new Set();
  const allowedExts = new Set(['.ldb', '.log', '.json', '.localstorage', '.sqlite', '.db']);
  const skipDirs = new Set(['stremio-cache', 'cache', 'code cache', 'gpucache', 'dawnwebgpucache', 'dawngraphitecache', 'shadercache']);

  function walk(dir, depth) {
    if (depth > 5) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }

    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (seen.has(full)) continue;
      seen.add(full);

      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name.toLowerCase())) continue;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (!allowedExts.has(ext)) continue;
        try {
          const st = fs.statSync(full);
          if (st.size > 0 && st.size <= 40 * 1024 * 1024) {
            files.push({ full, ext, mtimeMs: st.mtimeMs });
          }
        } catch (_) {}
      }
    }
  }

  for (const r of roots) {
    if (fs.existsSync(r)) walk(r, 0);
  }

  // Newest files first so most recent authKey/addons win
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files;
}

function scanTextForStremioData(text, out) {
  // 1. Extract Stremio profile auth key (from JSON like "auth":{"key":"...","user":{"email":"..."}})
  const authRegex = /"auth"\s*:\s*\{\s*"key"\s*:\s*"([^"]{16,128})"(?:[\s\S]{0,400}?"email"\s*:\s*"([^"]+)")?/g;
  let m;
  while ((m = authRegex.exec(text)) !== null) {
    const key = m[1];
    const email = m[2] || '';
    if (key && !out.authKeys.some((a) => a.key === key)) {
      out.authKeys.push({ key, email });
    }
  }

  // Also check reversed key ordering ("user":{...},"key":"...")
  const keyOnlyRegex = /"authKey"\s*:\s*"([^"]{16,128})"/g;
  while ((m = keyOnlyRegex.exec(text)) !== null) {
    const key = m[1];
    if (key && !out.authKeys.some((a) => a.key === key)) {
      out.authKeys.push({ key, email: '' });
    }
  }

  // 2. Extract manifest.json URLs (especially Torrentio / Debrid addons, which use `|` separators)
  const urlRegex = /https?:\/\/[a-zA-Z0-9._~:/?#\[\]@!$&'()*+,;=%|-]{8,600}?\/manifest\.json/g;
  while ((m = urlRegex.exec(text)) !== null) {
    const rawUrl = m[0].replace(/\\+$/, '');
    if (rawUrl.includes('127.0.0.1') || rawUrl.includes('localhost')) continue;
    if (rawUrl.includes('com.stremio.turbo.')) continue;
    out.urls.add(rawUrl);
  }
}

function scanUtf16BothAlignments(buf, out) {
  if (!buf.includes(0x00)) return;
  scanTextForStremioData(buf.toString('utf16le'), out);
  if (buf.length > 1) {
    scanTextForStremioData(buf.subarray(1).toString('utf16le'), out);
  }
}

function scanBufferForStremioData(buf, ext, out) {
  // Always scan raw UTF-8/latin1 + UTF-16LE (both even and odd byte alignments)
  scanTextForStremioData(buf.toString('latin1'), out);
  scanUtf16BothAlignments(buf, out);

  // For LevelDB .ldb files, also decompress Snappy SSTable blocks
  if (ext === '.ldb') {
    const blocks = extractLdbBlocks(buf);
    for (const b of blocks) {
      scanTextForStremioData(b.toString('latin1'), out);
      scanUtf16BothAlignments(b, out);
    }
  }
}

function detectDebridInfo(urlStr, manifestName = '') {
  const lower = `${urlStr} ${manifestName}`.toLowerCase();
  const providers = [
    { key: 'alldebrid', label: 'AllDebrid', match: /alldebrid|\[ad\+?\]|\bad=/i },
    { key: 'realdebrid', label: 'Real-Debrid', match: /realdebrid|real-debrid|\[rd\+?\]|\brd=/i },
    { key: 'torbox', label: 'TorBox', match: /torbox|\[tb\+?\]/i },
    { key: 'premiumize', label: 'Premiumize', match: /premiumize|\[pm\+?\]/i },
    { key: 'debridlink', label: 'Debrid-Link', match: /debridlink|debrid-link|\[dl\+?\]/i },
    { key: 'offcloud', label: 'Offcloud', match: /offcloud/i },
    { key: 'easydebrid', label: 'EasyDebrid', match: /easydebrid/i },
  ];

  for (const p of providers) {
    if (p.match.test(lower)) return p;
  }
  return null;
}

function maskSensitiveUrl(urlStr) {
  return String(urlStr || '')
    .replace(/(alldebrid|realdebrid|premiumize|torbox|debridlink|apikey|api_key|key|token)=([^|/&]+)/gi, (_, k, v) => {
      const shown = v.length > 6 ? v.slice(0, 3) + '•••' + v.slice(-3) : '••••••';
      return `${k}=${shown}`;
    });
}

function isStreamAddonCandidate(urlStr, manifest) {
  const lower = urlStr.toLowerCase();
  if (lower.includes('cinemeta') || lower.includes('opensubtitles') || lower.includes('watchhub') || lower.includes('local-addon')) {
    return false;
  }
  if (manifest && Array.isArray(manifest.resources)) {
    const hasStream = manifest.resources.some((r) =>
      typeof r === 'string' ? r === 'stream' : r && r.name === 'stream'
    );
    if (!hasStream) return false;
  }
  return true;
}

function scoreAddon(item) {
  let score = 0;
  const lowerUrl = item.transportUrl.toLowerCase();
  if (item.debrid && item.debrid.key === 'alldebrid') score += 100;
  else if (item.debrid) score += 80;
  if (lowerUrl.includes('torrentio')) score += 50;
  else if (lowerUrl.includes('comet') || lowerUrl.includes('mediafusion') || lowerUrl.includes('jackettio') || lowerUrl.includes('aiostreams')) {
    score += 30;
  }
  return score;
}

function stremioApiPost(endpoint, payload) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = https.request(
      `${STREMIO_API_BASE}/${endpoint}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          'User-Agent': 'Stremio-Turbo-Proxy/1.0',
        },
        timeout: 15000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try {
            const json = JSON.parse(text);
            if (json.error) {
              return reject(new Error(json.error.message || JSON.stringify(json.error)));
            }
            resolve(json.result || json);
          } catch (err) {
            reject(new Error(`Respuesta inválida de Stremio API (HTTP ${res.statusCode})`));
          }
        });
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('Timeout conectando con api.strem.io')));
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function loginStremio(email, password) {
  const result = await stremioApiPost('login', {
    type: 'Login',
    email: String(email || '').trim(),
    password: String(password || ''),
    facebook: false,
  });
  if (!result || !result.authKey) {
    throw new Error('No se pudo iniciar sesión en Stremio (verificá email y contraseña)');
  }
  return {
    authKey: result.authKey,
    email: (result.user && result.user.email) || email,
  };
}

async function fetchAddonsByAuthKey(authKey) {
  const result = await stremioApiPost('addonCollectionGet', {
    type: 'AddonCollectionGet',
    authKey,
    update: true,
  });

  const rawAddons = Array.isArray(result && result.addons) ? result.addons : [];
  const items = [];

  for (const entry of rawAddons) {
    const url = entry && entry.transportUrl;
    const manifest = (entry && entry.manifest) || {};
    if (!url || !/^https?:\/\//i.test(url)) continue;
    if (manifest.id && String(manifest.id).startsWith('com.stremio.turbo.')) continue;
    if (!isStreamAddonCandidate(url, manifest)) continue;

    const debrid = detectDebridInfo(url, manifest.name || '');
    items.push({
      transportUrl: url,
      maskedUrl: maskSensitiveUrl(url),
      name: manifest.name || inferAddonName(url),
      version: manifest.version || '',
      id: manifest.id || '',
      debrid: debrid ? { key: debrid.key, label: debrid.label } : null,
      source: 'stremio-account',
    });
  }

  items.sort((a, b) => scoreAddon(b) - scoreAddon(a));
  return { addons: items, rawAddons };
}

async function installTurboAddonToAccount(authKey, transportUrl, manifest) {
  // 1. Fetch latest complete addon collection so we never lose any existing addon
  const result = await stremioApiPost('addonCollectionGet', {
    type: 'AddonCollectionGet',
    authKey,
    update: true,
  });

  const existing = Array.isArray(result && result.addons) ? result.addons : [];

  // 2. Remove any previous Turbo Proxy entry (by id prefix or same transportUrl)
  const filtered = existing.filter((item) => {
    const id = item && item.manifest && item.manifest.id ? String(item.manifest.id) : '';
    if (id.startsWith('com.stremio.turbo.')) return false;
    if (item && item.transportUrl === transportUrl) return false;
    return true;
  });

  // 3. Append our Turbo Proxy addon entry
  filtered.push({
    transportUrl,
    transportName: '',
    manifest,
    flags: { official: false, protected: false },
  });

  // 4. Push updated collection back to Stremio cloud (syncs automatically to Android TV)
  const res = await stremioApiPost('addonCollectionSet', {
    type: 'AddonCollectionSet',
    authKey,
    addons: filtered,
  });

  return { ok: true, totalAddons: filtered.length, result: res };
}

function inferAddonName(urlStr) {
  const lower = urlStr.toLowerCase();
  if (lower.includes('torrentio')) return 'Torrentio';
  if (lower.includes('comet')) return 'Comet';
  if (lower.includes('mediafusion')) return 'MediaFusion';
  if (lower.includes('jackettio')) return 'Jackettio';
  try {
    return new URL(urlStr).hostname;
  } catch (_) {
    return 'Stremio Addon';
  }
}

async function detectFromLocalStremio(customRoots) {
  const roots = customRoots || getStremioSearchRoots();
  const files = collectCandidateFiles(roots);

  const scanOut = {
    authKeys: [],
    urls: new Set(),
  };

  for (const f of files) {
    try {
      const buf = fs.readFileSync(f.full);
      scanBufferForStremioData(buf, f.ext, scanOut);
    } catch (_) {
      // Skip locked or unreadable files gracefully
    }
  }

  let validAuth = null;
  const addonMap = new Map();

  // First try detected authKeys against Stremio API for authoritative, clean addon list
  for (const candidate of scanOut.authKeys) {
    try {
      const { addons } = await fetchAddonsByAuthKey(candidate.key);
      validAuth = candidate;
      for (const a of addons) {
        addonMap.set(a.transportUrl, a);
      }
      break;
    } catch (_) {
      // Expired or stale token; try next
    }
  }

  // Also include directly discovered local URLs (useful if offline or Stremio 4 local cache)
  for (const url of scanOut.urls) {
    if (addonMap.has(url)) continue;
    if (!isStreamAddonCandidate(url, null)) continue;
    const debrid = detectDebridInfo(url);
    const isKnown = /torrentio|comet|mediafusion|jackettio|aiostreams|annatar|knightcrawler/i.test(url);
    if (!debrid && !isKnown) continue;

    addonMap.set(url, {
      transportUrl: url,
      maskedUrl: maskSensitiveUrl(url),
      name: inferAddonName(url) + (debrid ? ` (${debrid.label})` : ''),
      version: '',
      id: '',
      debrid: debrid ? { key: debrid.key, label: debrid.label } : null,
      source: 'local-files',
    });
  }

  const addons = Array.from(addonMap.values());
  addons.sort((a, b) => scoreAddon(b) - scoreAddon(a));

  return {
    scannedFiles: files.length,
    authDetected: Boolean(validAuth),
    authEmail: validAuth ? validAuth.email : '',
    authKey: validAuth ? validAuth.key : '',
    addons,
  };
}

module.exports = {
  snappyUncompress,
  extractLdbBlocks,
  scanBufferForStremioData,
  detectDebridInfo,
  maskSensitiveUrl,
  detectFromLocalStremio,
  loginStremio,
  fetchAddonsByAuthKey,
  installTurboAddonToAccount,
};
