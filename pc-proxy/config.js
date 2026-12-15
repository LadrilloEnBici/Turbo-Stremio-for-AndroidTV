'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, 'config.json');

const DEFAULTS = {
  port: 7788,
  publicHost: '',
  upstreamManifestUrl: '',
  connections: 12,
  chunkSizeMB: 2,
  bufferSizeMB: 256,
  keepBehindChunks: 4,
  idleTimeoutSec: 300,
  requestTimeoutMs: 25000,
};

function getLanIPs() {
  const ifaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const lower = name.toLowerCase();
      const isVirtual =
        lower.includes('vethernet') ||
        lower.includes('wsl') ||
        lower.includes('hyper-v') ||
        lower.includes('virtual') ||
        lower.includes('vmware') ||
        lower.includes('vbox') ||
        lower.includes('docker') ||
        lower.includes('tailscale') ||
        lower.includes('zerotier') ||
        lower.includes('loopback');

      let priority = isVirtual ? 10 : 0;
      if (info.address.startsWith('192.168.')) priority -= 3;
      else if (info.address.startsWith('10.')) priority -= 2;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(info.address)) priority -= 1;

      candidates.push({
        name,
        address: info.address,
        isVirtual,
        priority,
      });
    }
  }

  candidates.sort((a, b) => a.priority - b.priority);
  return candidates;
}

function detectBestLanIP() {
  const ips = getLanIPs();
  return ips.length > 0 ? ips[0].address : '127.0.0.1';
}

function sanitizeConfig(raw) {
  const merged = { ...DEFAULTS, ...(raw || {}) };
  merged.port = clampInt(merged.port, 1024, 65535, DEFAULTS.port);
  merged.connections = clampInt(merged.connections, 1, 32, DEFAULTS.connections);
  merged.chunkSizeMB = clampInt(merged.chunkSizeMB, 1, 16, DEFAULTS.chunkSizeMB);
  merged.bufferSizeMB = clampInt(merged.bufferSizeMB, 32, 2048, DEFAULTS.bufferSizeMB);
  merged.keepBehindChunks = clampInt(merged.keepBehindChunks, 1, 32, DEFAULTS.keepBehindChunks);
  merged.idleTimeoutSec = clampInt(merged.idleTimeoutSec, 30, 3600, DEFAULTS.idleTimeoutSec);
  merged.requestTimeoutMs = clampInt(merged.requestTimeoutMs, 5000, 120000, DEFAULTS.requestTimeoutMs);
  merged.publicHost = typeof merged.publicHost === 'string' ? merged.publicHost.trim() : '';
  merged.upstreamManifestUrl = typeof merged.upstreamManifestUrl === 'string'
    ? normalizeManifestUrl(merged.upstreamManifestUrl.trim())
    : '';
  return merged;
}

function normalizeManifestUrl(input) {
  if (!input) return '';
  let url = input.replace(/^stremio:\/\//i, 'https://');
  if (!/^https?:\/\//i.test(url)) {
    url = 'https://' + url;
  }
  return url;
}

function clampInt(val, min, max, fallback) {
  const n = parseInt(val, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const data = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      return sanitizeConfig(data);
    }
  } catch (err) {
    console.warn('[Config] Error leyendo config.json, usando valores por defecto:', err.message);
  }
  const cfg = sanitizeConfig({});
  saveConfig(cfg);
  return cfg;
}

function saveConfig(cfg) {
  const clean = sanitizeConfig(cfg);
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(clean, null, 2) + '\n', 'utf8');
  return clean;
}

function getEffectiveHost(cfg) {
  return cfg.publicHost || detectBestLanIP();
}

module.exports = {
  DEFAULTS,
  CONFIG_PATH,
  getLanIPs,
  detectBestLanIP,
  loadConfig,
  saveConfig,
  sanitizeConfig,
  normalizeManifestUrl,
  getEffectiveHost,
};
